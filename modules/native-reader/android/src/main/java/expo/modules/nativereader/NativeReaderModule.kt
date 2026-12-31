package expo.modules.nativereader

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 完整原生阅读器（v0.6.11）：正文由 Android 原生文本布局渲染，
 * 原生分页滑动、长按选区+手柄、划线高亮、听读高亮。
 * 数据/事件协议见 src/core/nativeReader.js。
 */
class NativeReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReader")

    View(NativeReaderView::class) {
      Events(
        "onPageSettled", "onSelection", "onSelectionRects",
        "onTap", "onHighlightTap", "onImageTap", "onSelectionEdge"
      )

      Prop("pagesJson") { view: NativeReaderView, json: String ->
        view.setPages(json)
      }
      Prop("styleJson") { view: NativeReaderView, json: String ->
        view.setStyle(json)
      }
      Prop("highlightsJson") { view: NativeReaderView, json: String ->
        view.setHighlights(json)
      }
      Prop("selectionJson") { view: NativeReaderView, json: String ->
        view.setSelection(json)
      }
      Prop("listenPara") { view: NativeReaderView, para: Int ->
        view.setListenPara(para)
      }
      Prop("targetIndex") { view: NativeReaderView, index: Int ->
        view.targetIndex = index
      }
      Prop("targetAnimated") { view: NativeReaderView, animated: Boolean ->
        view.targetAnimated = animated
      }
      Prop("targetNonce") { view: NativeReaderView, nonce: Int ->
        view.applyTarget(nonce)
      }
    }
  }
}
