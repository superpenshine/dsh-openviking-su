# dsh-openviking-su

DSH 插件：在设置页管理多个 OpenViking token，并在每个对话里选择使用哪个账户。对话的消息归所选账户，模型调用的 OpenViking 工具也只看得到所选账户的记忆。

## 何时使用

- 同一台机器上有多个 OpenViking 账户或用户，希望不同对话的记忆分别存放、互不可见。
- 不想改 `~/.openviking/ovcli.conf` 就能在对话之间切换身份。
- 已安装 dsh-memory-plugin（下称 dmp），它始终以 `ovcli.conf` 里的身份工作。

## 具体方案

### 原理

dmp 只有一个 HTTP client，身份在启动时定下，改配置文件不影响已运行的 DSH。它把运行时对象注册为 Cordis 服务 `openvikingMemory`，监听器都通过这个对象上的方法工作。本插件依赖该服务并替换这些方法：按会话查出所选的 token，让调用落在「以该 token 建的 client」上。

- **token 列表**：明文存于 `~/.dsh/dsh-openviking-su/tokens.json`。输入 token 后防抖 600ms 请求 `GET /health`，响应里的 `account_id`、`user_id` 即回显，随 token 一起保存。
- **会话的选择**：下拉选中后执行 `/ov-token <id>`，DSH 自动把该命令写进会话日志；重开会话时从日志读回。
- **按会话路由**：每个 token 一个视图对象（`Object.create(runtime)`，自带 client 与会话表），dmp 的原方法在其上运行，请求即携带该 token。对话中途切换，切换前的消息归原账户。
- **模型工具**：为 dmp 自身 token 以外的每个 token 各启动一个 MCP 代理（工具名 `mcp__openviking_<id>__*`），并用 `tools.restrict` 只显示会话所选账户的那组工具。

### 安装

```cmd
dsh plugin --profile desktop add <本目录>
```

用 DSH 自带的启动器（`D:\DeepSeekHarness\resources\runtime\cli\bin\dsh.cmd`）安装本地目录，之后重启 DSH。改了代码只需重启，不必重装。

### 使用

1. 设置 → **OpenViking 账户** → 添加 token，粘贴后等回显 `account / user`。
2. 在对话输入框下方「完全权限」旁的下拉里选账户，仅对当前对话生效。

### 排查

诊断记录在 `~/.dsh/dsh-openviking-su/trace.log`：宿主端启动、远程服务是否发布、每次校验的结果、代理是否起来。

DSH 禁用一个插件时**只在宿主进程的 stderr 里说明原因**，主进程只把它留在内存里，磁盘上任何地方都找不到。`scripts/capture-host.mjs` 用主进程自己的参数另起一个宿主并留下它的 stderr 与诊断记录，可以在不退出 DSH 的情况下读到原因：

```powershell
node scripts/capture-host.mjs $env:TEMP\ovsu-capture 30
```

**DSH 起不来时**，先看 `%APPDATA%\@deepseek-ai\dsh-desktop\logs\` 里最新的 `crash-*-host.log`：宿主启动失败的完整错误和堆栈就在 `--- error ---` 下面，直接指向出事的文件和行。

### 开发

```powershell
npm test               # 单元测试
npm run verify:routing # 用真实 dmp 运行时 + 真实 token，验证按会话路由
```

`scripts/extract-dsh-packages.mjs` 从 `app.asar` 解出 DSH 的包，供测试对着真实代码跑；PowerShell 和 ripgrep 都读不了 asar 里的文件。

## lessons

- **安装必须走 DSH 的启动器，不能手改 `package.json` 再建目录链接**。DSH 认的是包管理器的记录（`pnpm-lock.yaml`），手改的登记在插件列表里看得到、浏览器端也加载，但宿主端不会启动。用 `dsh plugin --profile desktop ls` 确认，它会列出真正安装的包。
- **宿主端不工作时先看 `trace.log` 有没有**。没有，说明 `apply` 没跑完；有，再看里面走到哪一步。本次宿主端就是被插件自己的诊断代码弄崩的（见下一条）。
- **从 Cordis 上下文读任何服务，都必须先在 `inject` 里声明**。没声明的读会抛 `cannot get property "x" without inject`，而且是**在读取那一刻**抛，`ctx.x?.y` 挡不住（上下文是代理）。同理不能直接 `ctx.x = …`（`without provide`）。凡是读上下文的地方都要核对：遍历对话读 `agents`、隐藏工具读 `tools`。启动阶段抛出的异常会让**整个宿主退出**，DSH 起不来。
- **插件的后台回调不要让异常往上冒**。在宿主启动期间跑的回调里抛异常等于让 DSH 崩溃；能重做的操作（如重新应用工具限制）应当捕获、写诊断记录、下次再做。
- **测试用的假上下文必须照 Cordis 的规则拒绝未声明的读写**。普通对象读什么都有，测试全绿而宿主启动即崩。`lib/test-cordis-context.js` 是这样的代理：判断「上下文自带的成员」要用 Cordis `Context` 的固定清单，**不能**取假对象自己的键，因为假对象上放着的正是那些需要核对的服务。测试的辅助方法（如 `extend`）要放在代理之外。
- **验证「不抛异常」的测试要断言效果**。回调里加了捕获之后，「没有异常」永远成立，测试照样全绿而功能并没生效。要断言的是结果：比如「代理起来后，该对话的默认账户工具确实被隐藏」。
- **浏览器端调宿主端，三处都与直觉相反**，错一处界面就停在「校验中」且不报错：
  1. 要先调 `ctx.remote.$mount(贡献)` 把宿主端接口挂载出来，挂载后它才作为服务 `remote.<命名空间>` 存在；
  2. 参数**按位置**传，不是传一个按名字的对象；
  3. 返回值永远是 `{ ok, value }` 或 `{ ok, false, error }`，真正的结果在 `value` 里。
- **远程方法名不能与网关命名空间服务的保留名相同**（`remove`、`ctx`、`has` 等），否则整个挂载被拒。方法的参数必须是有名字的普通标识符，网关靠读源码取参数名。
- **宿主端推事件到浏览器端需要 DSH 代码生成器产出的登记文件**，无构建步骤的插件做不到。改为在用户打开菜单时重新取列表。
- **DSH 只把插件声明的 `peerDependencies` 提供给插件**。要用 `@deepseek-ai/dsh-mcp-client` 这类内置包，必须在 `package.json` 里声明，dmp 就是这么做的。
- **以链接方式安装的插件，从自己的真实路径解析不到 profile 里的包**（Node 从文件所在目录向上找 `node_modules`）。要找 profile 里的包，从 profile 的 `package.json` 出发用 `createRequire` 解析；profile 目录取自 DSH 提供的 `profileContext.dir`。
- **本机 Node 24.21 的 `import.meta.resolve` 第二个参数（父 URL）不生效**，总是从自身文件解析。需要「从别处解析」时用 `createRequire(url).resolve()`。
- **测试替身必须照真实网关的行为写**。替身直接返回结果、或按名字收参数，测试全绿而真实页面不工作；按真实行为写之后，同一条测试在修复前就变红。
- **替身返回可变对象要用拷贝**。返回同一个数组，测试往里 `push` 就等于改了组件自己的状态，过期的界面看起来是最新的。
- **「默认账户」按 token 判断，不按账户名**。两个 token 可以指向同一个账户却是不同的凭据，让一个去用另一个的代理等于悄悄换了凭据。
- **预发布版本号（`0.2.2-rc.1`）不在普通 SemVer 范围内**。判断插件与 DSH 是否兼容要用 DSH 自己的 `satisfies`（带 `includePrerelease`），否则连能正常工作的插件也会被判为不兼容。
