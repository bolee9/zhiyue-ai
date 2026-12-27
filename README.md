# 知阅 AI

个人本地 AI 阅读器：多格式导入（EPUB/TXT/DOCX/HTML/Markdown）、AI 中文朗读（云端神经语音 + 系统语音双引擎）、阅读/听书自由切换、后台播放与锁屏控制。无账号、无社交、书籍只存本地。

## 技术栈
React Native + Expo SDK 52，一套代码 iOS/Android。
云端编译：GitHub Actions（.github/workflows/build.yml）产出 Android APK 与未签名 iOS IPA。

## 本地运行
```bash
npm install
npx expo start
```

## 测试
```bash
npm test   # 解析器测试
```

## AI 朗读配置
设置页选择「云端神经语音」并填写语音代理地址。
代理协议：POST {proxyUrl}/tts {text, voice, speed} -> audio/mpeg。
API Key 只保存在代理服务端，客户端不硬编码。详见 ARCHITECTURE.md。
