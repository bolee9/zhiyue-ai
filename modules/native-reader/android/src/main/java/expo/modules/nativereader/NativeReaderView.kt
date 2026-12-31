package expo.modules.nativereader

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.os.Handler
import android.os.Looper
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.AbsoluteSizeSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.ImageSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineHeightSpan
import android.text.style.MetricAffectingSpan
import android.text.style.UnderlineSpan
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.PagerSnapHelper
import androidx.recyclerview.widget.RecyclerView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private data class NRRange(
  val startPara: Int, val startOffset: Int, val endPara: Int, val endOffset: Int
)

private data class NRSegment(
  val para: Int, val start: Int, val end: Int,
  val attrStart: Int, val attrLength: Int,
  val heading: Int, val imageName: String?
)

private data class NRHighlight(val id: String, val range: NRRange, val bg: Int, val dot: Int)

private class NRStyle {
  var fontSize = 18f
  var lineHeight = 1.75f
  var fontFamily = "default"
  var fontWeight = 400
  var textColor = Color.BLACK
  var bgColor = Color.WHITE
  var accentColor = Color.rgb(31, 61, 51)
  var marginH = 22f
  var topPad = 76f
  var bottomReserve = 44f
  var paraSpacing = 16f
  var indentPx = 0f
}

private fun nrColor(s: String?): Int {
  if (s.isNullOrBlank()) return Color.BLACK
  val t = s.trim()
  if (t.startsWith("#")) {
    return try { Color.parseColor(t) } catch (e: Exception) { Color.BLACK }
  }
  val nums = t.split(Regex("[(),a-zA-Z ]+")).filter { it.isNotEmpty() }
    .mapNotNull { it.toDoubleOrNull() }
  if (nums.size >= 3) {
    val a = if (nums.size >= 4) (nums[3] * 255).roundToInt() else 255
    return Color.argb(a, nums[0].roundToInt(), nums[1].roundToInt(), nums[2].roundToInt())
  }
  return Color.BLACK
}

/**
 * 固定行高 Span（与 JS 锁定行高同一口径）。
 * v0.6.12 防缩守卫：只撑高、永不把行高缩到当前字体度量以下。
 * 旧版无条件改成目标值，段间距 span（16dp）作用到段末行时把
 * 正文行高（约31.5dp）缩回 16dp 小于字号，下一行压上来重叠
 * （短段落密集处大面积重叠、长段落中间行正常）。多个 span
 * 同行时先作用的撑高、后作用的若目标更小直接跳过，取最大值。
 */
private class FixedLineHeightSpan(private val heightPx: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence?, start: Int, end: Int,
    spanstartv: Int, lineHeight: Int, fm: Paint.FontMetricsInt?
  ) {
    if (fm == null) return
    val natural = fm.descent - fm.ascent
    if (natural <= 0) return
    if (heightPx <= natural) return // 防缩：目标不大于现行高则不动
    val extra = heightPx - natural
    fm.ascent -= extra / 2
    fm.descent += extra - extra / 2
    fm.top = fm.ascent
    fm.bottom = fm.descent
  }
}

/** 字体族/字重 Span（serif=宋体风格 / sans=黑体风格 / default=系统） */
private class FontSpan(private val family: String, private val bold: Boolean) :
  MetricAffectingSpan() {
  private fun apply(paint: TextPaint) {
    val style = if (bold) Typeface.BOLD else Typeface.NORMAL
    paint.typeface = when (family) {
      "serif" -> Typeface.create(Typeface.SERIF, style)
      "sans" -> Typeface.create(Typeface.SANS_SERIF, style)
      else -> Typeface.create(Typeface.DEFAULT, style)
    }
  }
  override fun updateDrawState(ds: TextPaint) = apply(ds)
  override fun updateMeasureState(paint: TextPaint) = apply(paint)
}

/** 选区覆盖层：选区矩形 + 双手柄（与 JS 模式同外观） */
private class SelectionOverlay(context: Context) : View(context) {
  var rects: List<RectF> = emptyList()
  var startHandle: Pair<Float, Float>? = null
  var endHandle: Pair<Float, Float>? = null
  private val density = resources.displayMetrics.density
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(76, 7, 193, 96)
  }
  private val green = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(7, 193, 96)
  }
  private val whiteStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.STROKE
    strokeWidth = 2f * density
  }

  init { isClickable = false; isFocusable = false }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val r = 2f * density
    for (rect in rects) canvas.drawRoundRect(rect, r, r, fill)
    fun handle(center: Pair<Float, Float>, stemDown: Boolean) {
      val (x, y) = center
      val stemH = 13f * density
      canvas.drawRect(
        x - 1.25f * density, if (stemDown) y else y - stemH,
        x + 1.25f * density, if (stemDown) y + stemH else y, green
      )
      canvas.drawCircle(x, y, 7.5f * density, green)
      canvas.drawCircle(x, y, 6.5f * density, whiteStroke)
    }
    startHandle?.let { handle(it, true) }
    endHandle?.let { handle(it, false) }
  }
}

@SuppressLint("ViewConstructor")
class NativeReaderView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext) {

  val onPageSettled by EventDispatcher<Map<String, Any>>()
  val onSelection by EventDispatcher<Map<String, Any>>()
  val onSelectionRects by EventDispatcher<Map<String, Any>>()
  val onTap by EventDispatcher<Map<String, Any>>()
  val onHighlightTap by EventDispatcher<Map<String, Any>>()
  val onImageTap by EventDispatcher<Map<String, Any>>()
  val onSelectionEdge by EventDispatcher<Map<String, Any>>()

  override val shouldUseAndroidLayout: Boolean = true

  private val density = resources.displayMetrics.density
  private fun dp(v: Float): Int = (v * density).roundToInt()
  private fun pxToDp(v: Float): Double = (v / density).toDouble()

  private var pages: List<JSONObject> = emptyList()
  private var style = NRStyle()
  private var highlights: List<NRHighlight> = emptyList()
  private var selection: NRRange? = null
  private var listenPara = -1
  private var currentIndex = 0
  var targetIndex = 0
  var targetAnimated = false
  private var lastNonce = -1
  private val bitmapCache = HashMap<String, Bitmap?>()

  private val layoutManager = object : LinearLayoutManager(context, HORIZONTAL, false) {
    var scrollable = true
    override fun canScrollHorizontally(): Boolean = scrollable && super.canScrollHorizontally()
  }
  private val recycler = RecyclerView(context)
  private val snapHelper = PagerSnapHelper()
  private val adapter = PageAdapter()

  // 手势状态
  private val handler = Handler(Looper.getMainLooper())
  private var downX = 0f
  private var downY = 0f
  private var downAt = 0L
  private var moved = false
  private var selecting = false
  private var handleWhich: String? = null
  private var lastSelectionEndAt = 0L
  private var longPressRunnable: Runnable? = null

  init {
    recycler.layoutManager = layoutManager
    recycler.adapter = adapter
    recycler.setHasFixedSize(true)
    recycler.overScrollMode = OVER_SCROLL_NEVER
    snapHelper.attachToRecyclerView(recycler)
    addView(recycler, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    recycler.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrollStateChanged(rv: RecyclerView, newState: Int) {
        if (newState == RecyclerView.SCROLL_STATE_IDLE) settle()
      }
    })
    // touchListener 在类末尾声明，post 到初始化完成后挂载
    recycler.post { recycler.addOnItemTouchListener(touchListener) }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w != oldw && w > 0) {
      adapter.notifyDataSetChanged()
      recycler.post { recycler.scrollToPosition(currentIndex) }
    }
  }

  // MARK: Props

  fun setPages(json: String) {
    val arr = try { JSONArray(json) } catch (e: Exception) { JSONArray() }
    pages = (0 until arr.length()).map { arr.optJSONObject(it) ?: JSONObject() }
    currentIndex = targetIndex.coerceIn(0, max(pages.size - 1, 0))
    adapter.notifyDataSetChanged()
    recycler.post {
      recycler.scrollToPosition(currentIndex)
      updateSelectionOverlays()
    }
  }

  fun setStyle(json: String) {
    val d = try { JSONObject(json) } catch (e: Exception) { return }
    val s = NRStyle()
    s.fontSize = d.optDouble("fontSize", 18.0).toFloat()
    s.lineHeight = d.optDouble("lineHeight", 1.75).toFloat()
    s.fontFamily = d.optString("fontFamily", "default")
    s.fontWeight = d.optInt("fontWeight", 400)
    s.textColor = nrColor(d.optString("textColor"))
    s.bgColor = nrColor(d.optString("bgColor"))
    s.accentColor = nrColor(d.optString("accentColor"))
    s.marginH = d.optDouble("marginH", 22.0).toFloat()
    s.topPad = d.optDouble("topPad", 76.0).toFloat()
    s.bottomReserve = d.optDouble("bottomReserve", 44.0).toFloat()
    s.paraSpacing = d.optDouble("paraSpacing", 16.0).toFloat()
    s.indentPx = d.optDouble("indentPx", 0.0).toFloat()
    style = s
    setBackgroundColor(s.bgColor)
    recycler.setBackgroundColor(s.bgColor)
    adapter.notifyDataSetChanged()
    recycler.post { updateSelectionOverlays() }
  }

  fun setHighlights(json: String) {
    val arr = try { JSONArray(json) } catch (e: Exception) { JSONArray() }
    highlights = (0 until arr.length()).mapNotNull { i ->
      val d = arr.optJSONObject(i) ?: return@mapNotNull null
      NRHighlight(
        d.optString("id"),
        NRRange(d.optInt("startPara"), d.optInt("startOffset"),
          d.optInt("endPara"), d.optInt("endOffset")),
        nrColor(d.optString("bg")), nrColor(d.optString("dot"))
      )
    }
    adapter.notifyDataSetChanged()
    recycler.post { updateSelectionOverlays() }
  }

  fun setSelection(json: String) {
    val next = try {
      val d = JSONObject(json)
      NRRange(d.optInt("startPara"), d.optInt("startOffset"),
        d.optInt("endPara"), d.optInt("endOffset"))
    } catch (e: Exception) { null }
    if (next != selection) {
      selection = next
      updateSelectionOverlays()
      emitSelectionRects()
    }
  }

  fun setListenPara(para: Int) {
    if (para != listenPara) {
      listenPara = para
      adapter.notifyDataSetChanged()
      recycler.post { updateSelectionOverlays() }
    }
  }

  fun applyTarget(nonce: Int) {
    if (nonce == lastNonce) return
    lastNonce = nonce
    val idx = targetIndex.coerceIn(0, max(pages.size - 1, 0))
    currentIndex = idx
    if (targetAnimated) recycler.smoothScrollToPosition(idx)
    else recycler.scrollToPosition(idx)
    recycler.post { updateSelectionOverlays() }
  }

  private fun settle() {
    if (pages.isEmpty()) return
    val snap = snapHelper.findSnapView(layoutManager) ?: return
    val idx = recycler.getChildAdapterPosition(snap)
    if (idx == RecyclerView.NO_POSITION) return
    currentIndex = idx
    updateSelectionOverlays()
    emitSelectionRects()
    onPageSettled(mapOf("index" to idx))
  }

  // MARK: 页适配器

  private inner class PageHolder(val root: FrameLayout) :
    RecyclerView.ViewHolder(root) {
    val textView = TextView(context)
    val overlay = SelectionOverlay(context)
    var segments: List<NRSegment> = emptyList()
    var boundIndex = -1

    init {
      textView.includeFontPadding = false
      textView.setLineSpacing(0f, 1f)
      root.addView(textView, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
      root.addView(overlay, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }
  }

  private inner class PageAdapter : RecyclerView.Adapter<PageHolder>() {
    override fun getItemCount(): Int = pages.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageHolder {
      val root = FrameLayout(context)
      val w = if (recycler.width > 0) recycler.width else parent.width
      root.layoutParams = RecyclerView.LayoutParams(
        if (w > 0) w else ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
      return PageHolder(root)
    }

    override fun onBindViewHolder(holder: PageHolder, position: Int) {
      holder.boundIndex = position
      val w = if (recycler.width > 0) recycler.width else width
      if (w > 0 && holder.root.layoutParams.width != w) {
        holder.root.layoutParams = RecyclerView.LayoutParams(
          w, ViewGroup.LayoutParams.MATCH_PARENT)
      }
      holder.root.setBackgroundColor(style.bgColor)
      buildPageText(holder, position)
      updateOverlay(holder)
    }
  }

  private fun loadBitmap(path: String): Bitmap? {
    if (bitmapCache.containsKey(path)) return bitmapCache[path]
    val clean = if (path.startsWith("file://")) path.substring(7) else path
    var bmp: Bitmap? = null
    try {
      val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(clean, opts)
      var sample = 1
      while (opts.outWidth / (sample * 2) >= 1080) sample *= 2
      bmp = BitmapFactory.decodeFile(clean,
        BitmapFactory.Options().apply { inSampleSize = sample })
    } catch (e: Exception) { bmp = null }
    if (bitmapCache.size > 24) bitmapCache.clear()
    bitmapCache[path] = bmp
    return bmp
  }

  private fun buildPageText(holder: PageHolder, position: Int) {
    if (position < 0 || position >= pages.size) return
    val page = pages[position]
    val sb = SpannableStringBuilder()
    val segments = mutableListOf<NRSegment>()
    var firstPiece = true

    fun appendPiece(text: CharSequence, seg: NRSegment,
                    applySpans: (SpannableStringBuilder, Int, Int) -> Unit) {
      if (!firstPiece) sb.append("\n")
      firstPiece = false
      val start = sb.length
      sb.append(text)
      applySpans(sb, start, sb.length)
      segments.add(seg.copy(attrStart = start, attrLength = sb.length - start))
    }

    // v0.6.12 段/标题间距：独立空行承载间距。先 "\n" 结束上一行，
    // 再放零宽字符成一空行，间距 span 只作用于零宽字符这一行，
    // 不再污染段末行行高。字号压到 1px 使空行自然高度趋零，
    // 行高由 FixedLineHeightSpan 精确撑到间距值。firstPiece 置
    // false，下一 piece 的 appendPiece 会补 "\n" 结束空行；
    // 间距在页尾时零宽空行即最后一行，高度即段后间距。
    fun appendSpacing(spacingDp: Float) {
      if (spacingDp <= 0) return
      sb.append("\n")
      val s = sb.length
      sb.append("\u200B")
      sb.setSpan(AbsoluteSizeSpan(1), s, sb.length,
        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      sb.setSpan(FixedLineHeightSpan(max(dp(spacingDp), 1)), s, sb.length,
        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      firstPiece = false // 下一 piece 补 "\n" 结束空行
    }

    val title = page.optString("title")
    if (title.isNotEmpty()) {
      appendPiece(title, NRSegment(-1, 0, title.length, 0, 0, 1, null)) { b, s, e ->
        b.setSpan(AbsoluteSizeSpan(dp(22f)), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        b.setSpan(FontSpan(style.fontFamily, true), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        b.setSpan(ForegroundColorSpan(style.textColor), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        b.setSpan(FixedLineHeightSpan(dp(30f)), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      // 标题下间距（独立空行，见 appendSpacing）
      appendSpacing(16f)
    }

    val items = page.optJSONArray("items") ?: JSONArray()
    for (i in 0 until items.length()) {
      val it = items.optJSONObject(i) ?: continue
      val para = it.optInt("para")
      val start = it.optInt("start")
      val end = it.optInt("end")
      val first = it.optBoolean("first")
      val last = it.optBoolean("last")
      val heading = it.optInt("heading").coerceIn(0, 3)
      val imagePath = it.optString("image")
      if (imagePath.isNotEmpty()) {
        val bmp = loadBitmap(imagePath)
        if (bmp != null) {
          val drawable = BitmapDrawable(resources, bmp)
          val w = max((if (recycler.width > 0) recycler.width else width) -
            dp(style.marginH) * 2, dp(10f))
          drawable.setBounds(0, 0, w, dp(240f))
          appendPiece("\uFFFC",
            NRSegment(para, start, end, 0, 0, 0, it.optString("imageName"))) { b, s, e ->
            b.setSpan(ImageSpan(drawable, ImageSpan.ALIGN_BASELINE), s, e,
              Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            b.setSpan(FixedLineHeightSpan(dp(240f)), s, e,
              Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          }
        } else {
          appendPiece("［图片］",
            NRSegment(para, start, end, 0, 0, 0, it.optString("imageName"))) { b, s, e ->
            b.setSpan(ForegroundColorSpan(style.textColor), s, e,
              Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          }
        }
      } else {
        val text = it.optString("text")
        val scale = floatArrayOf(1f, 1.35f, 1.2f, 1.1f)[heading]
        val sizeDp = style.fontSize * scale
        val linePx = dp(sizeDp * style.lineHeight * if (heading > 0) 1.25f else 1f)
        val color = if (para == listenPara && heading == 0) {
          style.accentColor
        } else style.textColor
        appendPiece(text, NRSegment(para, start, end, 0, 0, heading, null)) { b, s, e ->
          if (e > s) {
            b.setSpan(AbsoluteSizeSpan(dp(sizeDp)), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            b.setSpan(FontSpan(style.fontFamily, heading > 0 || style.fontWeight >= 600),
              s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            b.setSpan(ForegroundColorSpan(color), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            b.setSpan(FixedLineHeightSpan(linePx), s, e, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (first && heading == 0 && style.indentPx > 0) {
              b.setSpan(LeadingMarginSpan.Standard(dp(style.indentPx), 0), s, e,
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
          }
        }
      }
      if (last && style.paraSpacing > 0) {
        // 段间距：独立空行（与 iOS paragraphSpacing 同语义，v0.6.12）
        appendSpacing(style.paraSpacing)
      }
    }

    // 划线高亮（底纹 + 下划线）
    for (hl in highlights) {
      val r = attrRange(hl.range, segments) ?: continue
      if (r.second > r.first) {
        sb.setSpan(BackgroundColorSpan(hl.bg), r.first, r.second,
          Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sb.setSpan(UnderlineSpan(), r.first, r.second,
          Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }

    holder.segments = segments
    holder.textView.setPadding(
      dp(style.marginH), dp(style.topPad), dp(style.marginH), dp(style.bottomReserve))
    holder.textView.text = sb
  }

  // MARK: 偏移 <-> 几何

  private fun attrRange(range: NRRange, segments: List<NRSegment>): Pair<Int, Int>? {
    var lo: Int? = null
    var hi: Int? = null
    for (seg in segments) {
      if (seg.para < 0 || seg.imageName != null) continue
      if (seg.para < range.startPara || seg.para > range.endPara) continue
      val from = if (seg.para == range.startPara) {
        max(range.startOffset, seg.start)
      } else seg.start
      val to = if (seg.para == range.endPara) {
        min(range.endOffset, seg.end)
      } else seg.end
      if (to <= from) continue
      val a = seg.attrStart + (from - seg.start)
      val b = seg.attrStart + (to - seg.start)
      lo = if (lo == null) a else min(lo, a)
      hi = if (hi == null) b else max(hi, b)
    }
    val l = lo ?: return null
    val h = hi ?: return null
    return if (h > l) Pair(l, h) else null
  }

  /** 范围 -> 页内矩形（px，含 padding） */
  private fun rectsFor(range: NRRange, holder: PageHolder): List<RectF> {
    val layout: Layout = holder.textView.layout ?: return emptyList()
    val r = attrRange(range, holder.segments) ?: return emptyList()
    val padL = holder.textView.paddingLeft.toFloat()
    val padT = holder.textView.paddingTop.toFloat()
    val out = mutableListOf<RectF>()
    val startLine = layout.getLineForOffset(r.first)
    val endLine = layout.getLineForOffset(max(r.first, r.second - 1))
    for (line in startLine..endLine) {
      val left = if (line == startLine) {
        layout.getPrimaryHorizontal(r.first)
      } else layout.getLineLeft(line)
      val right = if (line == endLine) {
        layout.getPrimaryHorizontal(r.second)
      } else layout.getLineRight(line)
      val rect = RectF(
        padL + min(left, right), padT + layout.getLineTop(line),
        padL + max(left, right), padT + layout.getLineBottom(line)
      )
      if (rect.width() > 1 && rect.height() > 1) out.add(rect)
    }
    return out
  }

  /** 页内点（px）-> (para, offset) */
  private fun posAt(x: Float, y: Float, holder: PageHolder): Pair<Int, Int>? {
    val layout: Layout = holder.textView.layout ?: return null
    val line = layout.getLineForVertical(
      (y - holder.textView.paddingTop).roundToInt().coerceAtLeast(0))
    val idx = layout.getOffsetForHorizontal(
      line, x - holder.textView.paddingLeft)
    var best: NRSegment? = null
    var bestDist = Int.MAX_VALUE
    for (seg in holder.segments) {
      if (seg.para < 0 || seg.imageName != null) continue
      if (idx >= seg.attrStart && idx < seg.attrStart + seg.attrLength) {
        best = seg; bestDist = 0; break
      }
      val d = if (idx < seg.attrStart) seg.attrStart - idx
        else idx - (seg.attrStart + seg.attrLength)
      if (d < bestDist) { bestDist = d; best = seg }
    }
    val seg = best ?: return null
    val within = (idx - seg.attrStart).coerceIn(0, seg.end - seg.start)
    return Pair(seg.para, seg.start + within)
  }

  private fun currentHolder(): PageHolder? =
    recycler.findViewHolderForAdapterPosition(currentIndex) as? PageHolder

  private fun updateOverlay(holder: PageHolder) {
    val sel = selection
    if (sel == null) {
      holder.overlay.rects = emptyList()
      holder.overlay.startHandle = null
      holder.overlay.endHandle = null
      holder.overlay.invalidate()
      return
    }
    // 布局未完成时 post 后重算
    if (holder.textView.layout == null) {
      holder.textView.post { updateOverlay(holder) }
      return
    }
    val rs = rectsFor(sel, holder)
    holder.overlay.rects = rs
    val startOnPage = holder.segments.any {
      it.para == sel.startPara && sel.startOffset in it.start..it.end
    }
    val endOnPage = holder.segments.any {
      it.para == sel.endPara && sel.endOffset in it.start..it.end
    }
    holder.overlay.startHandle =
      if (startOnPage && rs.isNotEmpty()) Pair(rs.first().left, rs.first().top - dp(6f))
      else null
    holder.overlay.endHandle =
      if (endOnPage && rs.isNotEmpty()) Pair(rs.last().right, rs.last().bottom + dp(6f))
      else null
    holder.overlay.invalidate()
  }

  private fun updateSelectionOverlays() {
    for (i in 0 until recycler.childCount) {
      val holder = recycler.getChildViewHolder(recycler.getChildAt(i)) as? PageHolder
      if (holder != null) updateOverlay(holder)
    }
  }

  private fun rectsJSON(rects: List<RectF>): String {
    val arr = JSONArray()
    for (r in rects) {
      arr.put(JSONObject()
        .put("x", pxToDp(r.left)).put("y", pxToDp(r.top))
        .put("w", pxToDp(r.width())).put("h", pxToDp(r.height())))
    }
    return arr.toString()
  }

  private fun selectionRectsJSON(): String {
    val sel = selection ?: return "[]"
    val holder = currentHolder() ?: return "[]"
    return rectsJSON(rectsFor(sel, holder))
  }

  private fun emitSelectionRects() {
    onSelectionRects(mapOf("rectsJson" to selectionRectsJSON()))
  }

  // MARK: 手势

  private fun handleWhichAt(x: Float, y: Float): String? {
    if (selection == null) return null
    val holder = currentHolder() ?: return null
    val pageX = x - holder.root.left
    val pageY = y - holder.root.top
    val r = dp(28f).toFloat()
    holder.overlay.startHandle?.let {
      if (abs(pageX - it.first) < r && abs(pageY - it.second) < r) return "start"
    }
    holder.overlay.endHandle?.let {
      if (abs(pageX - it.first) < r && abs(pageY - it.second) < r) return "end"
    }
    return null
  }

  private fun emitEdgeIfNeeded(pageX: Float) {
    val w = if (recycler.width > 0) recycler.width else width
    if (pageX > w - dp(20f)) onSelectionEdge(mapOf("dir" to 1))
    else if (pageX < dp(20f)) onSelectionEdge(mapOf("dir" to -1))
  }

  private fun startSelectionAt(x: Float, y: Float) {
    val holder = currentHolder() ?: return
    val p = posAt(x - holder.root.left, y - holder.root.top, holder) ?: return
    selecting = true
    layoutManager.scrollable = false
    onSelection(mapOf("phase" to "start", "para" to p.first, "offset" to p.second))
  }

  private fun dragSelectionAt(x: Float, y: Float, which: String?) {
    val holder = currentHolder() ?: return
    val pageX = x - holder.root.left
    val p = posAt(pageX, y - holder.root.top, holder) ?: return
    if (which != null) {
      onSelection(mapOf("phase" to "handle", "which" to which,
        "para" to p.first, "offset" to p.second))
    } else {
      onSelection(mapOf("phase" to "drag", "para" to p.first, "offset" to p.second))
    }
    emitEdgeIfNeeded(pageX)
  }

  private fun endSelection() {
    selecting = false
    handleWhich = null
    layoutManager.scrollable = true
    lastSelectionEndAt = System.currentTimeMillis()
    onSelection(mapOf("phase" to "end", "rectsJson" to selectionRectsJSON()))
  }

  private fun handleTap(x: Float, y: Float) {
    if (System.currentTimeMillis() - lastSelectionEndAt < 500) return
    val holder = currentHolder() ?: return
    val pageX = x - holder.root.left
    val pageY = y - holder.root.top
    // 图片点按
    for (seg in holder.segments) {
      if (seg.imageName == null) continue
      val rs = rectsFor(NRRange(seg.para, seg.start, seg.para, seg.end), holder)
      // 图片段被 attrRange 过滤，改用 layout 行矩形估算
      val layout = holder.textView.layout
      if (layout != null && seg.attrLength > 0) {
        val line = layout.getLineForOffset(seg.attrStart)
        val rect = RectF(
          holder.textView.paddingLeft + layout.getLineLeft(line),
          (holder.textView.paddingTop + layout.getLineTop(line)).toFloat(),
          holder.textView.paddingLeft + layout.getLineRight(line),
          (holder.textView.paddingTop + layout.getLineBottom(line)).toFloat()
        )
        if (rect.contains(pageX, pageY)) {
          onImageTap(mapOf("name" to (seg.imageName ?: "")))
          return
        }
      }
      if (rs.any { it.contains(pageX, pageY) }) {
        onImageTap(mapOf("name" to (seg.imageName ?: "")))
        return
      }
    }
    // 点已划线
    for (hl in highlights) {
      val rs = rectsFor(hl.range, holder)
      if (rs.any {
          RectF(it.left - dp(2f), it.top - dp(2f),
            it.right + dp(2f), it.bottom + dp(2f)).contains(pageX, pageY)
        }) {
        onHighlightTap(mapOf(
          "noteId" to hl.id, "rectsJson" to rectsJSON(rs),
          "startPara" to hl.range.startPara, "startOffset" to hl.range.startOffset,
          "endPara" to hl.range.endPara, "endOffset" to hl.range.endOffset
        ))
        return
      }
    }
    if (selection != null) {
      selection = null
      updateSelectionOverlays()
      onSelection(mapOf("phase" to "clear"))
      return
    }
    val w = if (recycler.width > 0) recycler.width else width
    val zone = when {
      pageX < w * 0.3f -> "prev"
      pageX > w * 0.7f -> "next"
      else -> "bars"
    }
    onTap(mapOf("zone" to zone))
    if (zone == "prev" && currentIndex > 0) {
      recycler.smoothScrollToPosition(currentIndex - 1)
    } else if (zone == "next" && currentIndex < pages.size - 1) {
      recycler.smoothScrollToPosition(currentIndex + 1)
    }
  }

  private val touchListener = object : RecyclerView.OnItemTouchListener {
    override fun onInterceptTouchEvent(rv: RecyclerView, e: MotionEvent): Boolean {
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = e.x; downY = e.y
          downAt = System.currentTimeMillis()
          moved = false
          handleWhich = handleWhichAt(e.x, e.y)
          if (handleWhich != null) {
            layoutManager.scrollable = false
            return true
          }
          longPressRunnable?.let { handler.removeCallbacks(it) }
          val r = Runnable {
            if (!moved && !selecting) startSelectionAt(downX, downY)
          }
          longPressRunnable = r
          handler.postDelayed(r, 450)
        }
        MotionEvent.ACTION_MOVE -> {
          if (abs(e.x - downX) > dp(12f) || abs(e.y - downY) > dp(12f)) {
            if (!selecting) {
              moved = true
              longPressRunnable?.let { handler.removeCallbacks(it) }
            }
          }
          if (selecting || handleWhich != null) return true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          longPressRunnable?.let { handler.removeCallbacks(it) }
          if (e.actionMasked == MotionEvent.ACTION_UP && !moved && !selecting &&
            handleWhich == null && System.currentTimeMillis() - downAt < 300) {
            handleTap(e.x, e.y)
          }
        }
      }
      return selecting || handleWhich != null
    }

    override fun onTouchEvent(rv: RecyclerView, e: MotionEvent) {
      when (e.actionMasked) {
        MotionEvent.ACTION_MOVE -> {
          if (selecting) dragSelectionAt(e.x, e.y, null)
          else if (handleWhich != null) dragSelectionAt(e.x, e.y, handleWhich)
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          longPressRunnable?.let { handler.removeCallbacks(it) }
          if (selecting || handleWhich != null) endSelection()
        }
      }
    }

    override fun onRequestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {}
  }
}
