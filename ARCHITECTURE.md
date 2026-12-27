# 知阅 AI — 技术架构与开发计划

## 定位
个人本地阅读器：多格式导入 + AI 中文朗读 + 阅读/听书自由切换 + 后台播放。
无账号、无社交、无书城。书籍与进度只存本地。

## 技术选型
- **React Native + Expo（SDK 52）**：一套代码 iOS/Android；Expo 生态提供文件选择、文件系统、音频、系统语音。
- **云端编译：GitHub Actions**（用户已有 GitHub 账号 bolee9）
  - Android：ubuntu runner + JDK17 + Gradle → APK（debug 签名，可直接安装）
  - iOS：macos runner + `expo prebuild` + xcodebuild `CODE_SIGNING_ALLOWED=NO` → 未签名 IPA，用户自行签名（AltStore/Sideloadly/爱思等）
  - 不依赖本地 Mac；不要求 Apple Developer 账号；不上架
- **本地存储**：书籍原文与解析结果存 App 沙盒（expo-file-system），元数据/进度/设置存 AsyncStorage。退出不丢。

## 模块划分
```
src/core/parsers.js   格式解析：TXT/EPUB/DOCX/HTML/Markdown → {title, author, chapters[{title, paragraphs[]}]}
src/core/store.js     书架数据层：导入、去重(内容哈希)、删除、重命名、分类、进度
src/core/tts.js       TTS 抽象层：系统语音(expo-speech) / 云端语音(可配置代理) 双引擎
src/core/player.js    朗读队列：段落切分、暂停/继续/上下段、语速、位置记忆、高亮回调
src/screens/          书架 / 阅读 / 播放 / 导入 / 详情 / 设置
```

## AI 朗读方案（核心）
不把普通系统语音冒充 AI 朗读。双引擎架构：
1. **云端神经语音（主力，可替换供应商）**：App 只调用「语音代理接口」
   `POST {proxyUrl}/tts {text, voice, speed} -> audio/mpeg`
   API Key 只存在于代理服务端，客户端不硬编码。代理可部署在 Cloudflare Workers（免费额度）等，
   后端可接 Azure AI Speech / 讯飞 / 其他。设置页填代理地址即可切换供应商。
   - Azure 神经语音中文自然度第一梯队；免费额度每月 50 万字符，超出约 ¥110/百万字符量级
   - 讯飞中文发音与多音字处理好；有免费额度，商用按量付费
   - 具体价格以开通时官网为准，未经用户同意不产生任何付费
   - 云端朗读需把待朗读文本发送给语音服务商，设置页明确提示；书籍文件本身不上传
2. **系统语音（免费备用/离线）**：expo-speech 调用 iOS/Android 系统中文语音，无网可用。
3. 段落级队列 + 预取下一段音频，长篇连续朗读不断句；语速 0.8–2.5 倍；
   阅读位置与朗读位置共用同一进度模型（章+段），切换不丢位置；当前段高亮。

## 后台与锁屏
- expo-av Audio 设置 `playsInSilentModeIOS` + `staysActiveInBackground`，
  app.json 配置 iOS `UIBackgroundModes: [audio]`；云端音频走文件播放，天然支持锁屏/耳机线控的播放暂停与上下曲（段落）。
- 系统语音引擎在 iOS 后台会被系统限制，属平台限制，如实标注；后台听书请用云端引擎。

## 格式支持与限制（如实说明）
| 格式 | 状态 | 说明 |
|---|---|---|
| TXT | ✅ | 自动识别章节标题（第X章/节/回等），编码 UTF-8/GBK 容错 |
| EPUB | ✅ | 解析 OPF/spine/目录，提取封面与作者 |
| DOCX | ✅ | mammoth 提取正文，按标题样式分章 |
| HTML/Markdown | ✅ | 去标签/去标记，按标题分章 |
| PDF（文字版） | ⚠️ 阶段四 | RN 端 PDF 文本提取库成熟度有限，先做基础提取+兼容测试 |
| PDF（扫描版）OCR | ⚠️ 阶段四 | 需 OCR 引擎（端侧 ML Kit / 云端），独立功能，成本另行说明 |
| DOC（旧版二进制） | ❌ | 无成熟纯 JS 解析，建议转 DOCX 后导入 |

## 阶段计划
1. 基础阅读器：书架、导入、解析、阅读页、进度保存（本阶段）
2. AI 朗读：双引擎、音色/语速、段落队列、高亮同步
3. 后台播放、锁屏控制、阅读/朗读位置同步
4. PDF/EPUB/DOCX 兼容测试与 OCR 评估
5. GitHub Actions 云端编译 APK + 未签名 IPA，交付源码与说明

## 隐私
书籍默认只存本地，不上传；仅云端朗读时把当前朗读文本发给用户自己配置的语音代理。

## v0.2 界面优化（2026-12-27）
参照微信读书设计语言：底部 Tab（书架/设置）、生成式封面（分层色块模拟渐变+进度条）、
沉浸阅读（点按三区翻屏/呼出工具栏、章节进度滑杆、阅读设置面板）、目录（已读变灰+每章字数）、
书内搜索、书签列表、全屏听书页 + 跨页面迷你播放条（播放会话提升至 App 层）。
无新增原生依赖；store 扩展 chapterParas/totalParas 支持真实进度百分比。
