# Synduck

在一张大画布上组织对话、摘取文字、延伸提问，并检查每次 AI 回答实际使用了哪些上下文。支持 ChatGPT / Codex 登录、模型与思考深度选择、本地项目工具、MCP 和可追溯的 Windows 窗口操作。

## 从这里开始

| 你的目标                             | 阅读说明                                                    |
| ------------------------------------ | ----------------------------------------------------------- |
| 在 Windows 上安装，或从源码启动      | [安装与配置指南](docs/setup.md)                             |
| 登录 ChatGPT、选择模型或配置 API key | [模型与登录配置](docs/setup.md#连接-ai)                     |
| 用 iPhone／iPad 访问电脑上的画布     | [Windows 与 iOS 访问](docs/windows-ios.md)                  |
| 连接 MCP、使用桌面控制、回看操作     | [MCP 与桌面控制](docs/mcp-desktop-traces.md)                |
| 升级、保留数据、恢复失败的安装       | [本地执行器与版本更新](docs/local-runtime-updates.md)       |
| 在摘录中写备注、右键追加及拖曳尺寸   | [摘录与自由调整](docs/excerpt-memos.md)                     |
| 连接 GitHub、笔记与设计服务          | [账号与服务连接](docs/connections.md)                       |
| 为开源项目设置 GitHub 发布与自动更新 | [GitHub 发布配置](docs/github-updates.md)                   |
| 在 Synduck 界面中开发项目或自身      | [开发任务、Markdown 与尺寸调整](docs/developer-workflow.md) |

**发布方案：** 源码、Windows 安装包和更新清单统一放在 [Yukayuyu/synduck](https://github.com/Yukayuyu/synduck)。普通用户从 [Releases](https://github.com/Yukayuyu/synduck/releases) 下载 `ContextCanvas-Windows-<版本>.zip`，完整解压后运行 `Start-ContextCanvas.cmd`；安装和更新不需要 GitHub 账号或 token。首次 Release 附件就绪前可按下面的源码步骤运行。发布流程自动检查仓库公开状态、主分支 CI、版本和校验和，详见[发布说明](docs/github-updates.md#当前状态)。

文件与文字可从画布底部「參考」导入，按需加入对话。支持 TXT、Markdown、PDF 与 DOCX，详见[参考文件说明](docs/references.md)。

## macOS 安裝包

Apple Silicon 和 Intel Mac 可下載 [Releases](https://github.com/Yukayuyu/synduck/releases) 中的 `ContextCanvas-macOS-<版本>.zip`，完整解壓後雙擊 `Start-Synduck.command`。首次啟動會自動準備並校驗 Node.js 與依賴，無需 Homebrew。最低 macOS 13.5，詳見[Mac 啟動、資料與更新](docs/macos.md)。

## 从源码快速启动

需要 Git、Node.js **24.19.0** 和 pnpm **11.19.0**。公开仓库可匿名克隆；尚未公开时需要仓库访问权限。首次在 Windows PowerShell 中执行：

```powershell
git clone --branch main https://github.com/Yukayuyu/synduck.git
cd synduck
pnpm install --frozen-lockfile
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
pnpm db:migrate
pnpm build
pnpm start:local
```

macOS／Linux 只需把创建配置文件的那一行换成：

```sh
if [ ! -f .env ]; then cp .env.example .env; fi
```

保持启动器终端开启，在**运行后端的电脑**上打开浏览器，访问本机 `3001` 端口。首次默认是 **Demo 模式**，不需要任何密钥，也不会调用真实 AI。已有 `.env` 和 `data/` 会保留。

使用真实 AI：打开「模型與登入」→「使用 ChatGPT 帳號登入」→完成官方授权→选择「ChatGPT / Codex」、有效模型和思考深度→「使用此模式」。这条路径不需要另外填写 OpenAI API key。直接 API 模式、常见错误及完整命令见[配置指南](docs/setup.md)。

## 對話網與思路圖

空白工作區可直接提問，隨時切換到畫布查看分支。開啟「網狀思考」可讓同一個模型拆成 2 或 3 個方向並行回答，再綜合結果。操作、呼叫次數與停止方式見[網狀思考指南](docs/releases/0.19.0.md)。

右上角「思路圖」可總覽起點、分支與匯流，追溯來源，並將選取的多條思路帶入新的對話。操作與資料邊界見[思路圖指南](docs/thought-atlas.md)。

## 开发与验证

后续开发和交付都进入 `main`。开发时用 `pnpm dev`，前端端口为 `3000`，API 为 `3001`；与上面的日常启动方式择一运行，避免端口冲突。

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
```

浏览器测试前先运行 `build`。没有 Chromium 时，先执行 `pnpm exec playwright install chromium`；WebKit 手机布局测试另用 `pnpm exec playwright install webkit` 和 `pnpm exec playwright test --config playwright.webkit.config.ts`。Linux 还需 Playwright 对应的系统依赖。测试使用隔离数据库和受控模型，不会调用付费模型。

生成 Windows 包：

```sh
pnpm package:windows
# 在 Mac 上改用 pnpm package:macos
pnpm test:portable
```

输出在忽略跟踪的 `release-output/`。编译包包含前端、后端、启动器、Windows 桌面桥接、MIT 许可证和固定版本的运行依赖清单；依赖在目标电脑首次启动时安装。真实 `.env`、画布、登录数据和开发用 `node_modules` 不进入安装包。JavaScript 编译文件仍可被分析。

## 日常使用

1. 双击画布空白处，或点底部的「＋」直接开始对话，不需要先命名，标题取自第一个问题；输入和输出以相邻分块呈现。右上角「⋯」→「画布外观」可切换[三种风格](docs/ui-styles.md)。
2. 输入问题，可直接「傳送」，或先预览上下文再发送。不同对话可同时生成，分别停止、重试；切换卡片即可继续提问。详见[并行对话](docs/concurrent-conversations.md)。
3. 选中已保存的文字，选择「摘录」或「延伸提問」，创建保留来源的分支。
4. 拖动卡片标题移动位置；在正文中拖动用于选择文字。右键／卡片菜单提供复制、删除、恢复等操作。
5. 选择 ChatGPT / Codex，在普通画布提供后端项目目录和需求，直接在卡片授权连接。可逐次确认写入／命令，或授权本轮自动执行；MCP 和桌面仍逐次批准。确认、实时输出与操作记录都在原回答中，无需转交任务。详见[开发流程](docs/developer-workflow.md)。连接 GitHub 时直接在画布提出需求，或点顶部插头图标，在官方页面登录一次，后续画布共用；不需要填写 JSON 或手动配置 MCP，见[连接指南](docs/connections.md)。
6. 右上角「⋯」→「备份与恢复」可导出画布项目；完整数据与登录备份请见[配置指南](docs/setup.md#保存数据与升级)。

画布是视图，领域数据和来源记录是事实依据。每个 AI 回答保留对应的不可变输入上下文包；摘录保留原文、范围和内容 hash。普通画布回答可按需执行本地工具，操作独立追溯；工具结果不会悄悄写入已封存的上下文。

## 平台与数据

- Windows 可运行完整后端和目标窗口控制；macOS 可使用可攜式 ZIP 或從原始碼運行畫布、模型、本地檔案／終端與 MCP；Linux 可從原始碼運行。桌面視窗擷取與輸入驅動目前只支援 Windows。
- iOS 通过 Safari 访问持续运行的后端，需要配置可信 HTTPS 和工作区密码。它不能独立运行后端或控制手机其他 App。
- 数据保存在后端的 `data/`，包括 SQLite、模型设置、ChatGPT 登录和本地任务记录。密钥只放后端 `.env` 或安全环境设置，不能放到前端 `VITE_*` 变量。
- 这是单一拥有者的工作区；同一后端连接的设备共享画布和模型账号。

已通过的自动化覆盖包括 Windows／Linux 的编译包安装、升级与回退、窗口枚举，以及 Linux 上的 Chromium／WebKit 浏览器测试。实体 Windows 的截图／输入、真实账号生成和实体 iOS 的操作体验仍需实机验证。

## 项目说明

- [产品与设计规范](docs/product-spec.md)、[原始需求](docs/source-spec.md)、[开发进度](docs/progress.md)
- [上下文编译](docs/context-compiler.md)、[数据模型](docs/data-model.md)、[数据迁移](docs/migrations.md)
- [对话分块](docs/conversation-blocks.md)、[画布菜单](docs/canvas-actions.md)、[文本输入](docs/editor-input.md)
- [公开前检查与分支清理](docs/public-readiness.md)：旧分支已清理，历史提交仍保留；公开状态和发布流程没有因此自动改变。

## 许可证

项目代码采用 [MIT License](LICENSE)。第三方依赖和资产保留各自的许可证。`package.json` 的 `private: true` 只防止误发 npm 包，不控制 GitHub 的公开状态。

0.6.0 支持话题分组、输入分叉与多来源摘录汇合，见[操作说明](docs/thought-islands.md)。

0.7.0 支持多画布切换、独立草稿和跨画布摘录引用，见[多画布说明](docs/multiple-canvases.md)。

0.14.0 新增脉络链：模型知道每段背景来自哪条分支／汇合对话并沿链推理，见[脉络链说明](docs/context-chain.md)。

0.15.0 长对话优先保留最新消息，并可生成背景摘要代替放不下的较早内容，见[背景摘要说明](docs/summaries.md)。

0.16.0 新增 Claude 模式（自备 API key）、Enter 送出与更精简的界面，见 [Claude 模式](docs/claude.md)。

0.16.0 也新增筆記卡、有類型的卡片連結與 AI 腦力激盪，見[筆記、連結與腦力激盪](docs/thinking-tools.md)。
