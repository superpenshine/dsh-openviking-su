# dsh-openviking-su

DSH 插件：在设置页管理多个 OpenViking token，并在每个对话里选择使用哪个账户。对话的消息归所选账户，模型调用的 OpenViking 工具也只看得到所选账户的记忆。

## 何时使用

- 同一台机器上有多个 OpenViking 账户或用户，希望不同对话的记忆分别存放、互不可见。
- 不想改 `~/.openviking/ovcli.conf` 就能在对话之间切换身份。
- 已安装 dsh-memory-plugin（下称 dmp），它始终以 `ovcli.conf` 里的身份工作。

## 具体方案

### 原理

dmp 只有一个 HTTP client，身份在启动时定下，改配置文件不影响已运行的 DSH。它把运行时对象注册为 Cordis 服务 `openvikingMemory`，监听器都通过这个对象上的方法工作。本插件依赖该服务并替换这些方法：按会话查出所选的 token，让调用落在「以该 token 建的 client」上。

- **token 列表**：明文存于 `~/.dsh/dsh-openviking-su/tokens.json`（格式版本 2）。输入 token 后防抖 600ms 请求 `GET /health`，响应里的 `account_id`、`user_id` 即回显，随 token 一起保存。名称可以在填 token 之前先填，校验通过时随 token 一起保存。
- **OpenViking 服务器地址**：存在 `tokens.json` 的 `baseUrl` 里。没设（`null`）表示「跟随 dmp」，即 `ovcli.conf` 里 dmp 自己的地址（由 dmp 的 `resolveConfig` 读，插件不重复读）；也可以在设置页改成别的地址，重启后保留。兜底 `http://127.0.0.1:1933`。
- **改地址**：设置页改了地址后按「确定」才生效，按「取消」恢复原地址。生效时所有已存 token 按新地址重新识别一遍：识别得出的更新 `account/user`；识别不出的（token 属于别的服务器）**保留 token 文本、清空 `account/user`**，行里显示「无法识别」，不出现在对话的下拉里。全部结果**一次写入**文件。
- **地址的作用范围**：校验 token、选了账户的对话的记忆请求、各账户的 MCP 代理，都走设置页的地址。「默认」账户是 dmp 自己的，永远走 dmp 的地址和 dmp 的 token。
- **会话的选择**：下拉选中后执行 `/ov-su <id>`，DSH 自动把该命令写进会话日志，这就是选择的存储。宿主端向 `ctx.sessionProjections` 注册投影 `openvikingSu`，把日志里的 `/ov-su` 折叠成 `{ currentValue }`；浏览器端订阅 `session.projections.faceOf("openvikingSu")`，与官方权限选择器读 `permissions` 投影同一机制。**浏览器端读不到会话日志**，不要试图从 `session` 上把命令读回来。
- **命令的回显**：对话里的命令卡片显示 handler 返回的 `text`（`ov-su · 已切换到Home/admin`）；不返回 `text` 则 DSH 显示它自己的「已完成」。token 有名字时只显示名字（`已切换到家`）。
- **按会话路由**：包住 dmp 的 `host.read` 与全局 `fetch`。`read` 按会话查出所选 token 存进 `AsyncLocalStorage`；`fetch` 对「dmp 发往它自己服务器」的请求替换身份头，并在设置页选了别的地址时把请求**改写到那个地址**（token 只对签发它的服务器有效）。所选 token 识别不出（`account` 为空）或已被删除时，该对话按默认账户走，**发往 dmp 自己的服务器**；下拉的触发器、菜单里的勾、点「默认」是否发命令，三处都按这个「实际生效的账户」算。此时点「默认」会真的发 `/ov-su`，把失效的选择从会话日志里清掉——否则以后那个 token 又能识别时，对话会悄悄切回去。
- **模型工具**：为 dmp 自身 token 以外的每个 token 各启动一个 MCP 代理（工具名 `mcp__openviking_<id>__*`），并用 `tools.restrict` 只显示会话所选账户的那组工具。代理通过环境变量 `OPENVIKING_URL` 得知服务器地址，地址在启动时定死，所以改地址会**重启**所有代理；设置页增删 token 时代理也随之启停。
- **模型工具**：为 dmp 自身 token 以外的每个 token 各启动一个 MCP 代理（工具名 `mcp__openviking_<id>__*`），并用 `tools.restrict` 只显示会话所选账户的那组工具。

### 安装

```cmd
dsh plugin --profile desktop add <本目录>
```

用 DSH 自带的启动器（`D:\DeepSeekHarness\resources\runtime\cli\bin\dsh.cmd`）安装本地目录，之后重启 DSH。改了代码只需重启，不必重装。

### 使用

1. 设置 → **OpenViking 账户**。顶部是 OpenViking 服务器地址，默认是 dmp 配置里的那个。修改 url 仅对插件内设置的 token 生效（「默认」选项仍使用 `ovcli.conf` 中的配置）；改完按「确定」后所有 token 会重新识别一遍。
2. 添加 token：名称可以先填，粘贴 token 后等回显 `account / user`。
3. 在对话输入框下方「完全权限」旁的下拉里选账户，仅对当前对话生效。有名字的显示名字，没名字的显示 `account / user`。显示「无法识别」的 token 不在下拉里。
4. 也可以手敲 `/ov-su <token id>`，id 见对话卡片或 `tokens.json`。**不带参数的 `/ov-su` 是切回默认账户**，不是查询：命令一执行就被写进日志，而日志里的最后一条就是当前选择。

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
- **对话级的选项要做成会话投影，不要在浏览器端读日志**。浏览器端的 `Session` 没有 `events` 也没有 `ownEvents()`（事件在私有的 `eventSource` 里），从它上面读命令永远得到空。照 `dsh-permission-presets` 的做法：宿主端 `ctx.sessionProjections.register({ key, init, apply, wire })`，浏览器端订阅 `session.projections.faceOf(key)`。值由宿主从完整日志算出，切走切回、重连、日志未加载完都天然正确。
- **`apply` 对无关事件必须返回同一个 state 引用**。注册表靠 `Object.is` 判断是否向浏览器推帧；每次返回新对象等于整条对话每条事件都广播一帧。"重复选择同一账户"也要保持引用。
- **替身的形状要照真实对象写，多一个成员也会让测试说谎**。测试里的 Session 替身带了 `events`，真实对象没有，于是"从日志读回选择"这条从未成立的路径测试全绿。写替身前先去 DSH 的包里读真实类的公开成员（`scripts/extract-dsh-packages.mjs` 解出 `app.asar`），能对着真实类跑的测试就不要对着替身跑。
- **`register()` 的返回值既是 disposer 又是 thenable**。它是 `Object.assign(dispose, promise)`：直接调用即释放注册；`await` 它得到的是 `{ stateOf, dispose }` 句柄，不是 disposer。把它交给 `ctx.effect`（返回它）即可随插件卸载释放——Cordis 的 `effect` 先看 `typeof === "function"`，所以把它当 disposer 收集，不会去 await。
- **Cordis 上下文是代理：同一个服务读两次得到两个不同的包装，内部状态是共享的**。`ctx.get("x") !== ctx.get("x")`，但两者的内部 Map 是同一个。所以调试时不要用 `===` 判断"是不是同一个服务"。另：经 `ctx.inject(deps, cb)` 订阅的服务，要在回调收到的那个上下文上读，在插件自己的 ctx 上读会抛 `without inject`。
- **命令名是存储格式的一部分，改名等于让已存的选择失效**。本插件把「日志里最后一条名为 X 的命令」当作选择，命令名写在三处：宿主端读（`selection.js` 的 `COMMAND_NAME`）、投影折叠、浏览器端发送。改名前先扫一遍会话日志（`~/.dsh/sessions/**/session.v4.jsonl.zstd`，多帧 zstd）看有多少对话存了非默认选择；命令名只定义一次，浏览器端那份硬编码用一致性测试钉住。
- **「不带参数只查询、不改变选择」在本插件里做不到**。DSH 在运行 handler **之前**就把命令写进日志，而日志里的最后一条就是当前选择，所以不带参数的 `/ov-su` 必然是切回默认。官方 `/permission` 能无参数查询，是因为它的权限不从日志读回。这种情况文案要说真话（「已切换到默认」），不要写成「当前账户：…」。
- **命令卡片默认显示 DSH 自己的「已完成」**（`dsh-client-ui-chat` 的 `command.done`），只在不返回 `text` 时出现。要让卡片说明做了什么，handler 返回 `text` 即可，不必注册自定义卡片（`conversation.chat.commandview` 插槽成本高得多）。文字用下拉同一个标签函数（`selectLabel`），两处永远一致。
- **通往同一个服务的地址只定一次**。校验 token 的地址曾写死 `127.0.0.1:1933`，而路由用的是 dmp 的配置：服务器不在本机时，添加 token 显示「无法连接」，记忆却是通的。凡是"去哪儿找某个服务"，全插件只留一条规则、一个兜底常量。
- **dmp 的配置是异步到的，用到它的地方要等，不要在启动时定死**。传入一个"要的时候再问"的函数（返回 Promise），而不是启动时的值。dmp 模块本身加载失败也要兜住：代价只是用兜底地址，不能让插件其余部分跟着失效。
- **变异检查里"没被抓住"的那条，多半是测试断言错了对象**。"探测和记忆到达同一服务器"的测试比较了两个 URL 的 host，可路由地址错了时两个 URL 照样相等。要断言路由器**自己**的地址（`routerOf().serverUrl()`），而不是一个两边恰好相等的值。
- **让 dmp 的 MCP 代理指向别的服务器，用环境变量 `OPENVIKING_URL`**。代理启动时调 dmp 自己的 `resolveConnection`，优先级是 `host.baseUrl` > `OPENVIKING_URL` > `ovcli.conf` > 默认值；但「auto 模式、环境里没有凭据、`ovcli.conf` 里有凭据」时环境变量会被忽略。插件给代理的 env 本来就带 `OPENVIKING_API_KEY/ACCOUNT/USER`，所以不受这个限制。代理只在启动时读一次，地址变了必须重启代理。
- **路由要分清「dmp 发往哪」和「改写到哪」**。dmp 永远往它自己的服务器发请求，路由器靠这个地址识别哪些是 dmp 的请求；选了别的服务器后，要做的是把请求**改写**到新地址，而不是只换身份头。识别地址永远不变，目标地址才是可变的。只断言「请求没被动过」分不清「没被识别」和「识别了但不需要改」，要断言识别本身（`wouldRoute`）。
- **「重启后已选过地址」是单独的场景，要单独测**。启动时 store 里已有地址，路由器一装起来就该「识别 dmp 的、目标选定的」。只在运行中改地址的测试覆盖不到它——那时两个地址在安装时恰好相等，把两者弄反也测不出来。
- **改地址后识别不出的 token，对话里可能还选着它**。会话日志里记着它的 id，可它的 `account` 已被清空。路由器要把「没有 account 的 token」当作没选，否则对话会带着一个服务器不认的 token 发请求（401），记忆全丢。
- **重新识别的全部结果要一次写入**。先存地址、再逐个写回 token，中间读文件会看到「新地址 + 一半旧身份」，把已经失效的账户当成可用。`replaceAll` 一次写完。
- **代理列表只在启动时同步过一次**（既有缺陷，这次一并修了）。设置页新加的 token 要重启 DSH 才有代理。改成 token 有任何增删改都通知同步（`onTokensChanged`），且顺序必须是「先告知服务器、再同步 token」，否则代理会先在旧地址上起来一遍。
- **不要在 React 的状态更新函数里 `resolve` Promise 来"读最新状态"**。更新函数应当是纯函数，严格模式下会被调两次。防抖回调要带的参数（如名字）在每次调用时传进去，取最后一次。
