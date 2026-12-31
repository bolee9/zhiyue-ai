import ExpoModulesCore
import UIKit

// MARK: - 数据模型

private struct NRRange: Equatable {
  var startPara: Int
  var startOffset: Int
  var endPara: Int
  var endOffset: Int
}

private struct NRSegment {
  var para: Int          // -1 = 章标题（不可选）
  var start: Int         // 段内偏移（UTF-16，与 JS 同口径）
  var end: Int
  var attrStart: Int     // 在整页 attributed string 中的位置
  var attrLength: Int
  var heading: Int
  var imageName: String? // 非 nil 为图片段
}

private struct NRHighlight {
  var id: String
  var range: NRRange
  var bg: UIColor
  var dot: UIColor
}

private struct NRStyle {
  var fontSize: CGFloat = 18
  var lineHeight: CGFloat = 1.75
  var fontFamily: String = "default"
  var fontWeight: Int = 400
  var textColor: UIColor = .black
  var bgColor: UIColor = .white
  var accentColor: UIColor = .systemGreen
  var marginH: CGFloat = 22
  var topPad: CGFloat = 76
  var bottomReserve: CGFloat = 44
  var paraSpacing: CGFloat = 16
  var indentPx: CGFloat = 0
}

private func nrColor(_ s: String?) -> UIColor {
  guard let s = s?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return .black }
  if s.hasPrefix("#") {
    var hex = String(s.dropFirst())
    if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
    guard hex.count >= 6, let v = UInt64(hex.prefix(6), radix: 16) else { return .black }
    return UIColor(red: CGFloat((v >> 16) & 0xff) / 255,
                   green: CGFloat((v >> 8) & 0xff) / 255,
                   blue: CGFloat(v & 0xff) / 255, alpha: 1)
  }
  // rgba(r,g,b,a) / rgb(r,g,b)
  let nums = s.components(separatedBy: CharacterSet(charactersIn: "(),rgba "))
    .filter { !$0.isEmpty }.compactMap { Double($0) }
  if nums.count >= 3 {
    return UIColor(red: CGFloat(nums[0]) / 255, green: CGFloat(nums[1]) / 255,
                   blue: CGFloat(nums[2]) / 255,
                   alpha: nums.count >= 4 ? CGFloat(nums[3]) : 1)
  }
  return .black
}

private func nrJSON(_ json: String) -> Any? {
  guard let data = json.data(using: .utf8) else { return nil }
  return try? JSONSerialization.jsonObject(with: data)
}

private func nrInt(_ v: Any?) -> Int { (v as? NSNumber)?.intValue ?? 0 }
private func nrDouble(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }
private func nrBool(_ v: Any?) -> Bool { (v as? NSNumber)?.boolValue ?? false }

// MARK: - 选区覆盖层（选区矩形 + 双手柄，与 JS 模式同外观）

private final class NRSelectionOverlay: UIView {
  var rects: [CGRect] = []
  var startHandle: CGPoint?   // 页内坐标（手柄圆点中心）
  var endHandle: CGPoint?
  private let green = UIColor(red: 7 / 255, green: 193 / 255, blue: 96 / 255, alpha: 1)

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    isUserInteractionEnabled = false
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    ctx.setFillColor(green.withAlphaComponent(0.30).cgColor)
    for r in rects {
      let path = UIBezierPath(roundedRect: r, cornerRadius: 2)
      ctx.addPath(path.cgPath)
      ctx.fillPath()
    }
    // 手柄：圆点 + 竖线（start 在选区上方、end 在下方，与 JS 一致）
    func handle(_ center: CGPoint, stemDown: Bool) {
      ctx.setFillColor(green.cgColor)
      let stem = CGRect(x: center.x - 1.25,
                        y: stemDown ? center.y : center.y - 13,
                        width: 2.5, height: 13)
      ctx.fill(stem)
      let dot = CGRect(x: center.x - 7.5, y: center.y - 7.5, width: 15, height: 15)
      ctx.setFillColor(green.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor(UIColor.white.cgColor)
      ctx.setLineWidth(2)
      ctx.strokeEllipse(in: dot.insetBy(dx: 1, dy: 1))
    }
    if let s = startHandle { handle(s, stemDown: true) }
    if let e = endHandle { handle(e, stemDown: false) }
  }
}

// MARK: - 单页视图（TextKit 正文 + 选区覆盖层）

private final class NRPageView: UIView {
  let textView = UITextView()
  let overlay = NRSelectionOverlay()
  var segments: [NRSegment] = []
  var pageIndex: Int = -1

  override init(frame: CGRect) {
    super.init(frame: frame)
    textView.isEditable = false
    textView.isSelectable = false
    textView.isScrollEnabled = false
    textView.backgroundColor = .clear
    textView.textContainer.lineFragmentPadding = 0
    textView.showsVerticalScrollIndicator = false
    textView.showsHorizontalScrollIndicator = false
    addSubview(textView)
    addSubview(overlay)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    textView.frame = bounds
    overlay.frame = bounds
  }
}

// MARK: - 原生阅读器主视图

public final class NativeReaderView: ExpoView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
  let onPageSettled = EventDispatcher()
  let onSelection = EventDispatcher()
  let onSelectionRects = EventDispatcher()
  let onTap = EventDispatcher()
  let onHighlightTap = EventDispatcher()
  let onImageTap = EventDispatcher()
  let onSelectionEdge = EventDispatcher()

  private let scrollView = UIScrollView()
  private var pages: [[String: Any]] = []
  private var style = NRStyle()
  private var highlights: [NRHighlight] = []
  private var selection: NRRange?
  private var listenPara: Int = -1
  private var pageViews: [Int: NRPageView] = [:]
  private var currentIndex: Int = 0
  var targetIndex: Int = 0
  var targetAnimated: Bool = false
  private var lastNonce: Int = -1
  private var lastSelectionEndAt: TimeInterval = 0
  private var selecting = false
  private var handleDragWhich: String?
  private var longPress: UILongPressGestureRecognizer!
  private var handlePan: UIPanGestureRecognizer!

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    scrollView.isPagingEnabled = true
    scrollView.showsHorizontalScrollIndicator = false
    scrollView.showsVerticalScrollIndicator = false
    scrollView.delegate = self
    scrollView.decelerationRate = .fast
    scrollView.contentInsetAdjustmentBehavior = .never
    addSubview(scrollView)

    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.delegate = self
    scrollView.addGestureRecognizer(tap)

    longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
    longPress.minimumPressDuration = 0.45
    longPress.delegate = self
    scrollView.addGestureRecognizer(longPress)

    handlePan = UIPanGestureRecognizer(target: self, action: #selector(handleHandlePan(_:)))
    handlePan.delegate = self
    addGestureRecognizer(handlePan)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  private var pageW: CGFloat { max(bounds.width, 1) }
  private var pageH: CGFloat { max(bounds.height, 1) }

  public override func layoutSubviews() {
    super.layoutSubviews()
    let oldW = scrollView.frame.width
    scrollView.frame = bounds
    backgroundColor = style.bgColor
    scrollView.backgroundColor = style.bgColor
    relayoutPages()
    if oldW != bounds.width {
      scrollView.setContentOffset(
        CGPoint(x: CGFloat(currentIndex) * pageW, y: 0), animated: false)
    }
  }

  private func relayoutPages() {
    scrollView.contentSize = CGSize(width: pageW * CGFloat(max(pages.count, 1)), height: pageH)
    for (idx, pv) in pageViews {
      pv.frame = CGRect(x: CGFloat(idx) * pageW, y: 0, width: pageW, height: pageH)
    }
  }

  // MARK: Props

  func setPages(_ json: String) {
    pages = (nrJSON(json) as? [[String: Any]]) ?? []
    for pv in pageViews.values { pv.removeFromSuperview() }
    pageViews.removeAll()
    currentIndex = min(max(targetIndex, 0), max(pages.count - 1, 0))
    relayoutPages()
    ensureWindow(center: currentIndex)
    if bounds.width > 0 {
      scrollView.setContentOffset(
        CGPoint(x: CGFloat(currentIndex) * pageW, y: 0), animated: false)
    }
    updateSelectionOverlays()
  }

  func setStyle(_ json: String) {
    guard let d = nrJSON(json) as? [String: Any] else { return }
    var s = NRStyle()
    s.fontSize = CGFloat(nrDouble(d["fontSize"])) > 0 ? CGFloat(nrDouble(d["fontSize"])) : 18
    s.lineHeight = CGFloat(nrDouble(d["lineHeight"])) > 0 ? CGFloat(nrDouble(d["lineHeight"])) : 1.75
    s.fontFamily = (d["fontFamily"] as? String) ?? "default"
    s.fontWeight = nrInt(d["fontWeight"]) > 0 ? nrInt(d["fontWeight"]) : 400
    s.textColor = nrColor(d["textColor"] as? String)
    s.bgColor = nrColor(d["bgColor"] as? String)
    s.accentColor = nrColor(d["accentColor"] as? String)
    s.marginH = CGFloat(nrDouble(d["marginH"]))
    s.topPad = CGFloat(nrDouble(d["topPad"]))
    s.bottomReserve = CGFloat(nrDouble(d["bottomReserve"]))
    s.paraSpacing = CGFloat(nrDouble(d["paraSpacing"]))
    s.indentPx = CGFloat(nrDouble(d["indentPx"]))
    style = s
    backgroundColor = s.bgColor
    scrollView.backgroundColor = s.bgColor
    refreshWindowText()
  }

  func setHighlights(_ json: String) {
    let arr = (nrJSON(json) as? [[String: Any]]) ?? []
    highlights = arr.map { d in
      NRHighlight(
        id: (d["id"] as? String) ?? "",
        range: NRRange(startPara: nrInt(d["startPara"]),
                       startOffset: nrInt(d["startOffset"]),
                       endPara: nrInt(d["endPara"]),
                       endOffset: nrInt(d["endOffset"])),
        bg: nrColor(d["bg"] as? String),
        dot: nrColor(d["dot"] as? String))
    }
    refreshWindowText()
  }

  func setSelection(_ json: String) {
    var next: NRRange?
    if let d = nrJSON(json) as? [String: Any] {
      next = NRRange(startPara: nrInt(d["startPara"]),
                     startOffset: nrInt(d["startOffset"]),
                     endPara: nrInt(d["endPara"]),
                     endOffset: nrInt(d["endOffset"]))
    }
    if next != selection {
      selection = next
      updateSelectionOverlays()
      emitSelectionRects()
    }
  }

  func setListenPara(_ para: Int) {
    if para != listenPara {
      listenPara = para
      refreshWindowText()
    }
  }

  func applyTarget(nonce: Int) {
    if nonce == lastNonce { return }
    lastNonce = nonce
    let idx = min(max(targetIndex, 0), max(pages.count - 1, 0))
    currentIndex = idx
    ensureWindow(center: idx)
    if bounds.width > 0 {
      scrollView.setContentOffset(
        CGPoint(x: CGFloat(idx) * pageW, y: 0), animated: targetAnimated)
    }
    updateSelectionOverlays()
  }

  // MARK: 页窗口（当前 ±2 页常驻，其余回收）

  private func ensureWindow(center: Int) {
    guard !pages.isEmpty else { return }
    let lo = max(0, center - 2)
    let hi = min(pages.count - 1, center + 2)
    for idx in Array(pageViews.keys) where idx < lo || idx > hi {
      pageViews[idx]?.removeFromSuperview()
      pageViews.removeValue(forKey: idx)
    }
    for idx in lo...hi where pageViews[idx] == nil {
      let pv = NRPageView()
      pv.pageIndex = idx
      pv.frame = CGRect(x: CGFloat(idx) * pageW, y: 0, width: pageW, height: pageH)
      scrollView.addSubview(pv)
      pageViews[idx] = pv
      buildPageText(pv)
    }
    updateSelectionOverlays()
  }

  private func refreshWindowText() {
    for pv in pageViews.values { buildPageText(pv) }
    updateSelectionOverlays()
  }

  // MARK: TextKit 正文构建

  private func font(size: CGFloat, heading: Int) -> UIFont {
    let weight: UIFont.Weight
    if heading > 0 || style.fontWeight >= 700 { weight = .bold }
    else if style.fontWeight >= 600 { weight = .semibold }
    else if style.fontWeight >= 500 { weight = .medium }
    else { weight = .regular }
    if style.fontFamily == "serif" {
      if let f = UIFont(name: heading > 0 || weight == .bold ? "SongtiSC-Bold" : "SongtiSC-Regular",
                        size: size) {
        return f
      }
      let base = UIFont.systemFont(ofSize: size, weight: weight)
      if let desc = base.fontDescriptor.withDesign(.serif) {
        return UIFont(descriptor: desc, size: size)
      }
      return base
    }
    return UIFont.systemFont(ofSize: size, weight: weight)
  }

  private func paraStyle(heading: Int, first: Bool, last: Bool, isFirstItem: Bool)
    -> NSParagraphStyle {
    let ps = NSMutableParagraphStyle()
    let scale: CGFloat = [1, 1.35, 1.2, 1.1][min(max(heading, 0), 3)]
    let lh = style.fontSize * scale * style.lineHeight * (heading > 0 ? 1.25 : 1)
    ps.minimumLineHeight = lh
    ps.maximumLineHeight = lh
    ps.alignment = .left
    ps.lineBreakMode = .byWordWrapping
    ps.paragraphSpacing = last ? style.paraSpacing : 0
    if first && heading > 0 && !isFirstItem { ps.paragraphSpacingBefore = 18 }
    if first && heading == 0 && style.indentPx > 0 {
      ps.firstLineHeadIndent = style.indentPx
    }
    return ps
  }

  private func buildPageText(_ pv: NRPageView) {
    guard pv.pageIndex >= 0, pv.pageIndex < pages.count else { return }
    let page = pages[pv.pageIndex]
    let result = NSMutableAttributedString()
    var segments: [NRSegment] = []
    var firstPiece = true

    func appendPiece(_ piece: NSAttributedString, seg: NRSegment) {
      if !firstPiece {
        result.append(NSAttributedString(string: "\n"))
      }
      firstPiece = false
      var s = seg
      s.attrStart = result.length
      s.attrLength = piece.length
      result.append(piece)
      segments.append(s)
    }

    if let title = page["title"] as? String, !title.isEmpty {
      let ps = NSMutableParagraphStyle()
      ps.minimumLineHeight = 30
      ps.maximumLineHeight = 30
      ps.paragraphSpacing = 16
      let piece = NSAttributedString(string: title, attributes: [
        .font: font(size: 22, heading: 1),
        .foregroundColor: style.textColor,
        .paragraphStyle: ps,
      ])
      appendPiece(piece, seg: NRSegment(para: -1, start: 0, end: title.utf16.count,
                                        attrStart: 0, attrLength: 0, heading: 1,
                                        imageName: nil))
    }

    let items = (page["items"] as? [[String: Any]]) ?? []
    for (i, it) in items.enumerated() {
      let para = nrInt(it["para"])
      let start = nrInt(it["start"])
      let end = nrInt(it["end"])
      let first = nrBool(it["first"])
      let last = nrBool(it["last"])
      let heading = min(max(nrInt(it["heading"]), 0), 3)
      if let imagePath = it["image"] as? String {
        let attachment = NSTextAttachment()
        let path = imagePath.hasPrefix("file://")
          ? String(imagePath.dropFirst(7)) : imagePath
        if let img = UIImage(contentsOfFile: path) {
          attachment.image = img
        }
        let w = max(pageW - style.marginH * 2, 10)
        attachment.bounds = CGRect(x: 0, y: 0, width: w, height: 240)
        let piece = NSMutableAttributedString(attachment: attachment)
        let ps = NSMutableParagraphStyle()
        ps.paragraphSpacing = style.paraSpacing
        ps.alignment = .center
        piece.addAttribute(.paragraphStyle, value: ps,
                           range: NSRange(location: 0, length: piece.length))
        appendPiece(piece, seg: NRSegment(para: para, start: start, end: end,
                                          attrStart: 0, attrLength: 0, heading: 0,
                                          imageName: it["imageName"] as? String))
        continue
      }
      let text = (it["text"] as? String) ?? ""
      let scale: CGFloat = [1, 1.35, 1.2, 1.1][heading]
      let color = (para == listenPara && heading == 0)
        ? style.accentColor : style.textColor
      let piece = NSAttributedString(string: text, attributes: [
        .font: font(size: style.fontSize * scale, heading: heading),
        .foregroundColor: color,
        .paragraphStyle: paraStyle(heading: heading, first: first, last: last,
                                   isFirstItem: i == 0),
      ])
      appendPiece(piece, seg: NRSegment(para: para, start: start, end: end,
                                        attrStart: 0, attrLength: 0, heading: heading,
                                        imageName: nil))
    }

    // 划线高亮（底纹 + 下划线，与 JS 覆盖层同语义）
    for hl in highlights {
      if let r = attrRange(for: hl.range, segments: segments, total: result.length),
         r.length > 0 {
        result.addAttribute(.backgroundColor, value: hl.bg, range: r)
        result.addAttribute(.underlineStyle,
                            value: NSUnderlineStyle.single.rawValue, range: r)
        result.addAttribute(.underlineColor, value: hl.dot, range: r)
      }
    }

    pv.segments = segments
    pv.textView.textContainerInset = UIEdgeInsets(
      top: style.topPad, left: style.marginH,
      bottom: style.bottomReserve, right: style.marginH)
    pv.textView.attributedText = result
    pv.backgroundColor = style.bgColor
  }

  // MARK: 偏移 <-> 几何

  /** (para,offset) 范围 -> 整页 attributed 范围（与本页片段求交） */
  private func attrRange(for range: NRRange, segments: [NRSegment], total: Int)
    -> NSRange? {
    var lo: Int?
    var hi: Int?
    for seg in segments where seg.para >= 0 && seg.imageName == nil {
      if seg.para < range.startPara || seg.para > range.endPara { continue }
      let from = seg.para == range.startPara
        ? max(range.startOffset, seg.start) : seg.start
      let to = seg.para == range.endPara
        ? min(range.endOffset, seg.end) : seg.end
      if to <= from { continue }
      let a = seg.attrStart + (from - seg.start)
      let b = seg.attrStart + (to - seg.start)
      lo = min(lo ?? a, a)
      hi = max(hi ?? b, b)
    }
    guard let l = lo, let h = hi, h > l else { return nil }
    return NSRange(location: max(0, l), length: min(h, total) - max(0, l))
  }

  /** 范围 -> 页内矩形（TextKit enclosing rects） */
  private func rects(for range: NRRange, in pv: NRPageView) -> [CGRect] {
    let tv = pv.textView
    guard let total = tv.attributedText?.length,
          let r = attrRange(for: range, segments: pv.segments, total: total)
    else { return [] }
    let lm = tv.layoutManager
    let glyphs = lm.glyphRange(forCharacterRange: r, actualCharacterRange: nil)
    var out: [CGRect] = []
    lm.enumerateEnclosingRects(forGlyphRange: glyphs,
                               withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
                               in: tv.textContainer) { rect, _ in
      let shifted = rect.offsetBy(dx: self.style.marginH, dy: self.style.topPad)
      if shifted.width > 0.5, shifted.height > 0.5, shifted.minY < self.pageH {
        out.append(shifted)
      }
    }
    return out
  }

  /** 页内点 -> (para, offset)；标题/图片/空白返回 nil */
  private func pos(at point: CGPoint, in pv: NRPageView) -> (para: Int, offset: Int)? {
    let tv = pv.textView
    let containerPoint = CGPoint(x: point.x - style.marginH,
                                 y: point.y - style.topPad)
    var fraction: CGFloat = 0
    let idx = tv.layoutManager.characterIndex(
      for: containerPoint, in: tv.textContainer,
      fractionOfDistanceBetweenInsertionPoints: &fraction)
    // 找包含或最近的正文片段
    var best: NRSegment?
    var bestDist = Int.max
    for seg in pv.segments where seg.para >= 0 && seg.imageName == nil {
      if idx >= seg.attrStart && idx < seg.attrStart + seg.attrLength {
        best = seg
        bestDist = 0
        break
      }
      let d = idx < seg.attrStart
        ? seg.attrStart - idx
        : idx - (seg.attrStart + seg.attrLength)
      if d < bestDist { bestDist = d; best = seg }
    }
    guard let seg = best else { return nil }
    var within = idx - seg.attrStart
    if fraction > 0.5 { within += 1 }
    within = min(max(within, 0), seg.end - seg.start)
    return (seg.para, seg.start + within)
  }

  private func pageViewAt(contentPoint: CGPoint) -> (index: Int, pv: NRPageView, point: CGPoint)? {
    let idx = min(max(Int(contentPoint.x / pageW), 0), max(pages.count - 1, 0))
    ensureWindow(center: idx)
    guard let pv = pageViews[idx] else { return nil }
    return (idx, pv, CGPoint(x: contentPoint.x - CGFloat(idx) * pageW,
                              y: contentPoint.y))
  }

  // MARK: 选区覆盖层与矩形事件

  private func updateSelectionOverlays() {
    for pv in pageViews.values {
      guard let sel = selection else {
        pv.overlay.rects = []
        pv.overlay.startHandle = nil
        pv.overlay.endHandle = nil
        pv.overlay.setNeedsDisplay()
        continue
      }
      let rs = rects(for: sel, in: pv)
      pv.overlay.rects = rs
      // 手柄只画在端点所在页（该页矩形首/末）
      let startOnPage = pv.segments.contains {
        $0.para == sel.startPara && sel.startOffset >= $0.start && sel.startOffset <= $0.end
      }
      let endOnPage = pv.segments.contains {
        $0.para == sel.endPara && sel.endOffset >= $0.start && sel.endOffset <= $0.end
      }
      if startOnPage, let first = rs.first {
        pv.overlay.startHandle = CGPoint(x: first.minX, y: first.minY - 6)
      } else { pv.overlay.startHandle = nil }
      if endOnPage, let last = rs.last {
        pv.overlay.endHandle = CGPoint(x: last.maxX, y: last.maxY + 6)
      } else { pv.overlay.endHandle = nil }
      pv.overlay.setNeedsDisplay()
    }
  }

  /** 当前页选区矩形（视图坐标）JSON，供 JS 定位选区菜单 */
  private func selectionRectsJSON() -> String {
    guard let sel = selection, let pv = pageViews[currentIndex] else { return "[]" }
    let rs = rects(for: sel, in: pv)
    let arr: [[String: Double]] = rs.map {
      ["x": Double($0.minX), "y": Double($0.minY),
       "w": Double($0.width), "h": Double($0.height)]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: arr),
          let s = String(data: data, encoding: .utf8) else { return "[]" }
    return s
  }

  private func emitSelectionRects() {
    onSelectionRects(["rectsJson": selectionRectsJSON()])
  }

  // MARK: 手势

  public func gestureRecognizer(_ g: UIGestureRecognizer,
                                shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer)
    -> Bool {
    // 长按选区与滚动不并行；点按与滚动不并行（滑动不误触翻页点按）
    return false
  }

  public override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
    if g === handlePan {
      let loc = g.location(in: self)
      return handleWhich(at: loc) != nil
    }
    return true
  }

  /** 视图坐标点是否命中当前页手柄（28pt 热区） */
  private func handleWhich(at loc: CGPoint) -> String? {
    guard selection != nil, let pv = pageViews[currentIndex] else { return nil }
    if let s = pv.overlay.startHandle,
       hypot(loc.x - s.x, loc.y - s.y) < 28 { return "start" }
    if let e = pv.overlay.endHandle,
       hypot(loc.x - e.x, loc.y - e.y) < 28 { return "end" }
    return nil
  }

  @objc private func handleTap(_ g: UITapGestureRecognizer) {
    if Date().timeIntervalSince1970 - lastSelectionEndAt < 0.5 { return }
    let loc = g.location(in: scrollView)
    guard let (idx, pv, point) = pageViewAt(contentPoint: loc) else { return }
    // 图片点按
    for seg in pv.segments where seg.imageName != nil {
      let r = rects(for: NRRange(startPara: seg.para, startOffset: seg.start,
                                 endPara: seg.para, endOffset: seg.end), in: pv)
      // 图片附件矩形：attrRange 对图片段被过滤，改用 glyph boundingRect
      _ = r
      let lm = pv.textView.layoutManager
      let glyphs = lm.glyphRange(
        forCharacterRange: NSRange(location: seg.attrStart, length: seg.attrLength),
        actualCharacterRange: nil)
      var imgRect = lm.boundingRect(forGlyphRange: glyphs, in: pv.textView.textContainer)
      imgRect = imgRect.offsetBy(dx: style.marginH, dy: style.topPad)
      if imgRect.contains(point), let name = seg.imageName {
        onImageTap(["name": name])
        return
      }
    }
    // 点已划线出菜单
    for hl in highlights {
      let rs = rects(for: hl.range, in: pv)
      if rs.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(point) }) {
        let viewRects: [[String: Double]] = rs.map {
          ["x": Double($0.minX), "y": Double($0.minY),
           "w": Double($0.width), "h": Double($0.height)]
        }
        let json = (try? JSONSerialization.data(withJSONObject: viewRects))
          .flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        onHighlightTap([
          "noteId": hl.id, "rectsJson": json,
          "startPara": hl.range.startPara, "startOffset": hl.range.startOffset,
          "endPara": hl.range.endPara, "endOffset": hl.range.endOffset,
        ])
        return
      }
    }
    if selection != nil {
      selection = nil
      updateSelectionOverlays()
      onSelection(["phase": "clear"])
      return
    }
    let zone = point.x < pageW * 0.3 ? "prev" : (point.x > pageW * 0.7 ? "next" : "bars")
    onTap(["zone": zone])
    if zone == "prev", idx > 0 {
      scrollView.setContentOffset(CGPoint(x: CGFloat(idx - 1) * pageW, y: 0), animated: true)
    } else if zone == "next", idx < pages.count - 1 {
      scrollView.setContentOffset(CGPoint(x: CGFloat(idx + 1) * pageW, y: 0), animated: true)
    }
  }

  @objc private func handleLongPress(_ g: UILongPressGestureRecognizer) {
    let loc = g.location(in: scrollView)
    switch g.state {
    case .began:
      guard let (_, pv, point) = pageViewAt(contentPoint: loc),
            let p = pos(at: point, in: pv) else { return }
      selecting = true
      scrollView.isScrollEnabled = false
      onSelection(["phase": "start", "para": p.para, "offset": p.offset])
    case .changed:
      guard selecting, let (_, pv, point) = pageViewAt(contentPoint: loc),
            let p = pos(at: point, in: pv) else { return }
      onSelection(["phase": "drag", "para": p.para, "offset": p.offset])
      emitEdgeIfNeeded(pointX: point.x)
    case .ended, .cancelled, .failed:
      if selecting {
        selecting = false
        scrollView.isScrollEnabled = true
        lastSelectionEndAt = Date().timeIntervalSince1970
        onSelection(["phase": "end", "rectsJson": selectionRectsJSON()])
      }
    default:
      break
    }
  }

  @objc private func handleHandlePan(_ g: UIPanGestureRecognizer) {
    let loc = g.location(in: self)
    switch g.state {
    case .began:
      handleDragWhich = handleWhich(at: loc)
      if handleDragWhich != nil {
        scrollView.panGestureRecognizer.isEnabled = false
        scrollView.isScrollEnabled = false
      }
    case .changed:
      guard let which = handleDragWhich,
            let pv = pageViews[currentIndex],
            let p = pos(at: loc, in: pv) else { return }
      onSelection(["phase": "handle", "which": which,
                   "para": p.para, "offset": p.offset])
      emitEdgeIfNeeded(pointX: loc.x)
    case .ended, .cancelled, .failed:
      if handleDragWhich != nil {
        handleDragWhich = nil
        scrollView.panGestureRecognizer.isEnabled = true
        scrollView.isScrollEnabled = true
        lastSelectionEndAt = Date().timeIntervalSince1970
        onSelection(["phase": "end", "rectsJson": selectionRectsJSON()])
      }
    default:
      break
    }
  }

  private func emitEdgeIfNeeded(pointX: CGFloat) {
    if pointX > pageW - 20 {
      onSelectionEdge(["dir": 1])
    } else if pointX < 20 {
      onSelectionEdge(["dir": -1])
    }
  }

  // MARK: UIScrollViewDelegate

  public func scrollViewDidScroll(_ sv: UIScrollView) {
    guard pageW > 0, !pages.isEmpty else { return }
    let idx = min(max(Int((sv.contentOffset.x / pageW).rounded()), 0), pages.count - 1)
    if pageViews[idx] == nil { ensureWindow(center: idx) }
  }

  private func settle() {
    guard pageW > 0, !pages.isEmpty else { return }
    let idx = min(max(Int((scrollView.contentOffset.x / pageW).rounded()), 0),
                  pages.count - 1)
    currentIndex = idx
    ensureWindow(center: idx)
    updateSelectionOverlays()
    emitSelectionRects()
    onPageSettled(["index": idx])
  }

  public func scrollViewDidEndDecelerating(_ sv: UIScrollView) { settle() }
  public func scrollViewDidEndScrollingAnimation(_ sv: UIScrollView) { settle() }
  public func scrollViewDidEndDragging(_ sv: UIScrollView, willDecelerate: Bool) {
    if !willDecelerate { settle() }
  }
}
