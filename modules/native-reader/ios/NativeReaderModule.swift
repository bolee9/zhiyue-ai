import ExpoModulesCore

/**
 * 完整原生阅读器（v0.6.11）：正文由 TextKit 渲染，原生分页滑动、
 * 长按选区+手柄、划线高亮、听读高亮。数据/事件协议见
 * src/core/nativeReader.js 与 ReaderScreen 原生分支。
 */
public class NativeReaderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NativeReader")

    View(NativeReaderView.self) {
      Events(
        "onPageSettled", "onSelection", "onSelectionRects",
        "onTap", "onHighlightTap", "onImageTap", "onSelectionEdge"
      )

      Prop("pagesJson") { (view: NativeReaderView, json: String) in
        view.setPages(json)
      }
      Prop("styleJson") { (view: NativeReaderView, json: String) in
        view.setStyle(json)
      }
      Prop("highlightsJson") { (view: NativeReaderView, json: String) in
        view.setHighlights(json)
      }
      Prop("selectionJson") { (view: NativeReaderView, json: String) in
        view.setSelection(json)
      }
      Prop("listenPara") { (view: NativeReaderView, para: Int) in
        view.setListenPara(para)
      }
      Prop("targetIndex") { (view: NativeReaderView, index: Int) in
        view.targetIndex = index
      }
      Prop("targetAnimated") { (view: NativeReaderView, animated: Bool) in
        view.targetAnimated = animated
      }
      Prop("targetNonce") { (view: NativeReaderView, nonce: Int) in
        view.applyTarget(nonce: nonce)
      }
    }
  }
}
