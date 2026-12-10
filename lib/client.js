// dsh-openviking-su — browser half (served from exports["./client"]).
//
// Settings section for the OpenViking token list, plus the per-conversation
// account selector in the composer toolbar. DSH's module loader wraps this file
// and hands it `require`, through which React and the primitives arrive.
window.__ModuleLoader__.load({
	id: "dsh-openviking-su",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		var React = require("react");
		var Prm = require("@deepseek-ai/dsh-client-ui-primitives");
		var Menu = Prm.Menu;
		var Button = Prm.Button;
		var IconChevronDownOutlineRegular = Prm.IconChevronDownOutlineRegular;

		//#region pure helpers (kept identical to lib/labels.js, see labels.test.js)
		var DEFAULT_LABEL = "默认";
		function probeState(row) {
			// a notice row stands for the page, not for a token, so it always shows its message
			if (row.notice === true && row.error) return { kind: "error", error: row.error };
			if (typeof row.token !== "string" || row.token.trim() === "") return { kind: "idle" };
			if (row.probe === "error") return { kind: "error", error: row.error ?? "未知错误" };
			if (row.probe === "invalid") return { kind: "invalid" };
			if (row.probe === "unreachable") return { kind: "unreachable" };
			if (row.probe === "valid" && typeof row.account === "string" && row.account !== "") {
				return { kind: "valid", account: row.account, user: row.user ?? "" };
			}
			if (row.probe === undefined && typeof row.account === "string" && row.account !== "") {
				return { kind: "valid", account: row.account, user: row.user ?? "" };
			}
			if (isUnidentified(row)) return { kind: "unidentified" };
			return { kind: "pending" };
		}
		/** Whether a row is a saved token that the server in use would not name (see labels.js). */
		function isUnidentified(row) {
			return row.saved === true && row.probe === undefined && row.account === "";
		}
		function selectLabel(token) {
			var name = (token.name && token.name.trim()) || "";
			if (name !== "") return name;
			var account = token.account ?? "";
			var user = token.user ?? "";
			return user === "" ? account : account + " / " + user;
		}
		function selectOptions(tokens) {
			var usable = (tokens ?? []).filter(function (token) { return typeof token.account === "string" && token.account !== ""; });
			return [{ id: undefined, label: DEFAULT_LABEL, account: "", user: "" }].concat(usable.map(function (token) {
				return { id: token.id, label: selectLabel(token), name: token.name ?? "", account: token.account, user: token.user ?? "" };
			}));
		}
		function debounce(fn, wait) {
			var timer;
			var debounced = function () {
				var args = Array.prototype.slice.call(arguments);
				clearTimeout(timer);
				timer = setTimeout(function () {
					timer = undefined;
					fn.apply(undefined, args);
				}, wait);
			};
			debounced.cancel = function () {
				clearTimeout(timer);
				timer = undefined;
			};
			return debounced;
		}
		//#endregion

		//#region styles
		var CSS = [
			".ovsu-trigger{display:inline-flex;align-items:center;gap:4px;height:28px;min-width:0;max-width:240px;padding:0 6px 0 8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;font-weight:500;line-height:20px;cursor:pointer;}",
			".ovsu-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);}",
			".ovsu-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline:none;}",
			".ovsu-trigger-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}",
			".ovsu-chevron{display:inline-flex;flex:none;transition:transform .12s;}",
			".ovsu-chevron--open{transform:rotate(180deg);}",
			".ovsu-settings{padding:4px 2px;}",
			".ovsu-title{margin:0 0 4px;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);}",
			".ovsu-hint{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary);}",
			".ovsu-row{display:grid;grid-template-columns:minmax(90px,1fr) minmax(180px,2fr) minmax(120px,1.2fr) auto;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2);}",
			".ovsu-row input{box-sizing:border-box;width:100%;height:30px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:13px system-ui,sans-serif;}",
			".ovsu-row input:read-only{color:var(--dsw-alias-label-secondary);}",
			".ovsu-row input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);}",
			".ovsu-state{font-size:12px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);}",
			".ovsu-state--valid{color:var(--dsw-alias-label-secondary);}",
			".ovsu-state--invalid{color:var(--dsw-alias-state-danger,#d9534f);}",
			".ovsu-state--unreachable{color:var(--dsw-alias-state-warning,#c98a2b);}",
			".ovsu-state--unidentified{color:var(--dsw-alias-state-warning,#c98a2b);}",
			".ovsu-server{display:grid;grid-template-columns:minmax(180px,2fr) auto auto;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2);}",
			".ovsu-server input{box-sizing:border-box;width:100%;height:30px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:13px system-ui,sans-serif;}",
			".ovsu-server input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);}",
			".ovsu-server-note{margin:0 0 10px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary);}",
			".ovsu-state--error{color:var(--dsw-alias-state-danger,#d9534f);white-space:normal;word-break:break-all;}",
			".ovsu-button{height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;}",
			".ovsu-button:hover{background:var(--dsw-alias-bg-layer-3);}",
			".ovsu-button:disabled{opacity:.5;cursor:default;}",
			".ovsu-add{margin-top:10px;}",
			".ovsu-empty{padding:12px 0;font-size:12px;color:var(--dsw-alias-label-tertiary);}",
			".ovsu-notice{margin:0 0 10px;padding:6px 10px;border-radius:6px;font-size:12px;line-height:1.6;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);word-break:break-all;}",
		].join("");
		//#endregion

		//#region settings section
		/** Quiet period after the last keystroke before the token is probed. */
		var PROBE_WAIT_MS = 600;
		/** How long a probe or a save may take before the row stops waiting. */
		var PROBE_TIMEOUT_MS = 10000;
			/** How often the page looks again for the host face while it is not up yet. */
			var CONNECT_RETRY_MS = 500;
				/**
				 * How long the page keeps looking for the host face before it stops.
				 *
				 * Looking again is cheap, but it must not go on forever: a page left
				 * open on a host that never comes up would otherwise retry for as
				 * long as it stays open. After this long the page says so and waits
				 * for the user to reopen it.
				 */
				var CONNECT_GIVE_UP_MS = 30000;
		/**
		 * Give up on a request after `ms`, so one that never answers ends on the
		 * row as a message instead of an endless "checking".
		 *
		 * @param promise - the request.
		 * @param ms - the limit.
		 * @param what - name of the step, for the message.
		 * @returns the request's result, or a rejection when it took too long.
		 */
		function within(promise, ms, what) {
			var timer;
			var limit = new Promise(function (_, reject) {
				timer = setTimeout(function () { reject(new Error(what + "超时（" + ms + " 毫秒内没有回应）")); }, ms);
			});
			return Promise.race([promise, limit]).finally(function () { clearTimeout(timer); });
		}
		/** A row state that says what went wrong. */
		function failedState(message) {
			return { probe: "error", error: message };
		}
		/** The shortest useful form of an error. */
		function describe(error) {
			var text = error && error.message ? error.message : String(error);
			return text.length > 160 ? text.slice(0, 157) + "…" : text;
		}
		/**
		 * Call one method of the mounted host face.
		 *
		 * How the gateway takes arguments (`prepareInvocation`): BY POSITION,
		 * in the order the method's descriptor lists its parameters, and it
		 * sends each under that parameter's wire name. So a method is called
		 * with its values one by one, in descriptor order. Passing one object
		 * `{ token }` sends that object as the first argument, and the host
		 * reads a non-string token as invalid.
		 *
		 * It never throws and never hands back the host's value bare: it answers
		 * `{ ok: true, value }` or `{ ok: false, error }` (the gateway's
		 * `invoke`). So the envelope is opened here, once, for every caller: the
		 * host's value on success, and a rejected promise carrying the gateway's
		 * reason on failure.
		 *
		 * @param face - the mounted host face.
		 * @param method - the method's name.
		 * @param args - the arguments, in the method's parameter order.
		 * @returns the host's value.
		 * @rejects with the gateway's reason when the call failed.
		 */
		async function call(face, method, ...args) {
			var envelope = await face[method].call(face, ...args);
			if (envelope && envelope.ok === true) return envelope.value;
			var reason = envelope && envelope.error;
			var message = reason && reason.message ? reason.message : "宿主端没有回应（返回了无法识别的结果）";
			var error = new Error(message);
			if (reason && reason.code) error.code = reason.code;
			throw error;
		}
		function stateText(state) {
			switch (state.kind) {
				case "valid": return state.account + " / " + state.user;
				case "invalid": return "无效";
				case "unreachable": return "无法连接";
				case "unidentified": return "无法识别";
				case "error": return "出错：" + state.error;
				case "pending": return "校验中…";
				default: return "";
			}
		}
		function stateClass(state) {
			return "ovsu-state ovsu-state--" + state.kind;
		}
		function OvSettingsSection(props) {
			var e = React.createElement;
			var rowsState = React.useState([]);
			var rows = rowsState[0];
			var setRows = rowsState[1];
			// A page-level message (connecting, a failure) is a sentence of its own:
			// kept apart from the rows, so it never looks like a token to type into.
			var noticeState = React.useState("");
			var notice = noticeState[0];
			var setNotice = noticeState[1];
			/** The host face as it is right now: it appears some time after the page opens. */
			var face = function () { return props.remote && props.remote.openvikingSu; };
			// ---- the OpenViking server -------------------------------------------------
			// `baseUrl` is the user's choice, or null while they made none and the
			// plugin follows dmp; `effective` is the address actually in use, which
			// is what the box starts from so the user edits a real address.
			var serverState = React.useState({ baseUrl: null, effective: null });
			var server = serverState[0];
			var setServer = serverState[1];
			// what is in the box: the address in use until the user edits it
			var draftState = React.useState(null);
			var draft = draftState[0];
			var setDraft = draftState[1];
			// whether the new server is being asked about every token
			var switchingState = React.useState(false);
			var switching = switchingState[0];
			var setSwitching = switchingState[1];
			/**
			 * Show the stored tokens without touching a row the user is typing in.
			 *
			 * They may well have started before the host connection was up, and
			 * the list arriving later must not wipe what they typed. Drafts keep
			 * their place, in front.
			 *
			 * A row the page already holds under the same id is shown once: the
			 * stored version wins, because it is what the host really has.
			 *
			 * @param stored - the stored rows.
			 */
			var showStored = function (stored) {
				var storedIds = new Set(stored.map(function (row) { return row.id; }));
				setRows(function (current) {
					return current.filter(function (row) { return !row.saved && !storedIds.has(row.id); }).concat(stored);
				});
			};
			// when the page started looking for the host face, and the pending look
			var connectSince = Date.now();
			var connectTimer;
			var load = React.useCallback(function () {
				var remote = face();
				if (!remote || typeof remote.list !== "function") {
					// A failed mount will not mend itself, so it is reported and left at that.
					if (mountFailure) {
						setNotice("无法连接宿主端：" + mountFailure);
						return;
					}
					// The host connection is not up yet: say so, and look again shortly.
					// Only this case retries; a failed request reports and leaves it to the user.
					var lookedFor = Date.now() - connectSince;
					if (lookedFor >= CONNECT_GIVE_UP_MS) {
						clearTimeout(connectTimer);
						setNotice("一直连不上宿主端，已停止重试。请关闭再重新打开设置页。");
						return;
					}
					setNotice("正在连接宿主端…");
					connectTimer = setTimeout(load, CONNECT_RETRY_MS);
					return;
				}
				clearTimeout(connectTimer);
				setNotice("");
				// which server the tokens are verified against, and which one is in use
				call(remote, "getServer").then(function (answer) {
					if (!answer || typeof answer !== "object") return;
					setServer({ baseUrl: answer.baseUrl ?? null, effective: typeof answer.effective === "string" ? answer.effective : null });
				}).catch(function () { /* the list below says if the host is unreachable; the box just stays empty */ });
				call(remote, "list").then(function (list) {
					// the browser never receives the token text, so a saved row shows its mask
					showStored(list.map(function (token) {
						// a stored row keeps its host id for good, so that id serves as its page key
						return Object.assign({}, token, { key: token.id, token: token.tokenMask, saved: true, probe: undefined, error: undefined });
					}));
				}).catch(function (error) {
					// nothing can be listed, and the user needs to know why rather than see an empty page
					setNotice("读取已保存的 token 失败：" + describe(error));
				});
			}, []);
			React.useEffect(function () {
				load();
				return function () { clearTimeout(connectTimer); };
			}, [load]);
			/** Put one row into a given state. */
			var mark = function (id, patch) {
				setRows(function (current) {
					return current.map(function (row) { return row.key === id ? Object.assign({}, row, patch) : row; });
				});
			};
			var probeLater = React.useMemo(function () {
				var run = async function (id, token, name) {
					var result;
					try {
						result = await within(call(face(), "probe", token), PROBE_TIMEOUT_MS, "校验");
					} catch (error) {
						// the call itself failed: say so on the row, never leave it "checking"
						mark(id, failedState(describe(error)));
						return;
					}
					if (!result || typeof result.ok !== "boolean") {
						mark(id, failedState("宿主端返回了无法识别的结果"));
						return;
					}
					if (!result.ok) {
						mark(id, { probe: result.reason, account: "", user: "", error: undefined });
						return;
					}
					mark(id, { probe: "valid", account: result.account ?? "", user: result.user ?? "", role: result.role ?? "", error: undefined });
					var saved;
					try {
						saved = await within(call(face(), "save", { name: name, token: token, account: result.account, user: result.user, role: result.role }), PROBE_TIMEOUT_MS, "保存");
					} catch (error) {
						mark(id, failedState("校验通过，但保存失败：" + describe(error)));
						return;
					}
					mark(id, { id: saved.id, name: saved.name, account: saved.account, user: saved.user, token: saved.tokenMask, saved: true, error: undefined });
				};
				// The name is passed in rather than read back off the page: the
				// probe waits for the typing to settle, and the name typed meanwhile
				// is whatever the LAST call carried.
				return debounce(function (id, token, name) {
					var named = typeof name === "string" && name.trim() !== "" ? name.trim() : "";
					// every failure is already on the row; this only keeps an unhandled rejection quiet
					run(id, token, named).catch(function (error) { mark(id, failedState(describe(error))); });
				}, PROBE_WAIT_MS);
			}, []);
			React.useEffect(function () { return function () { probeLater.cancel(); }; }, [probeLater]);
			var onTokenInput = function (row, value) {
				// a changed token has no known identity yet, and no stale error
				mark(row.key, { token: value, probe: value.trim() === "" ? undefined : "running", account: "", user: "", error: undefined });
				probeLater.cancel();
				if (value.trim() !== "") probeLater(row.key, value.trim(), row.name ?? "");
			};
			var onNameInput = function (row, value) {
				mark(row.key, { name: value });
				if (!row.saved) {
					// a name typed while the token is still being checked goes with
					// that check, whenever it fires
					if (row.probe === "running" && typeof row.token === "string" && row.token.trim() !== "") probeLater(row.key, row.token.trim(), value);
					return;
				}
				call(face(), "rename", row.id, value).catch(function (error) { mark(row.key, failedState("改名失败：" + describe(error))); });
			};
			var remove = async function (row) {
				probeLater.cancel();
				if (row.saved) await call(face(), "deleteToken", row.id);
				setRows(function (current) {
					return current.filter(function (entry) { return entry.key !== row.key; });
				});
			};
			var add = function () {
				var key = "new-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
				setRows(function (current) {
					return current.concat([{ key: key, id: undefined, name: "", token: "", account: "", user: "", role: "", saved: false, probe: undefined }]);
				});
			};
			/** What the server box shows: what the user is typing, or the address in use. */
			var serverValue = draft === null ? server.effective : draft;
			/** Whether the box holds something other than what is saved: only then is there anything to confirm. */
			var serverEdited = draft !== null && draft !== (server.baseUrl ?? server.effective ?? "");
			// While the host is asking the new server about every token there is
			// nothing to confirm: the address in the box is on its way in, and a
			// second click would ask the host to adopt it all over again.
			var serverActionable = serverEdited && !switching;
			var onServerInput = function (value) { setDraft(value); };
			var cancelServer = function () { setDraft(null); };
			/**
			 * Adopt the address in the box.
			 *
			 * The host stores it and asks it who each stored token is; the rows
			 * then show what it answered, and a token it would not name reads
			 * "无法识别" and is offered as no account. Until the host has answered
			 * the page says it is re-identifying, and offers no second confirm.
			 */
			var confirmServer = function () {
				if (!serverEdited || switching) return;
				var address = String(draft ?? "").trim();
				if (address === "") return;
				setSwitching(true);
				call(face(), "setServer", address).then(function (answer) {
					setServer({ baseUrl: answer.baseUrl ?? address, effective: answer.baseUrl ?? address });
					setDraft(null);
					// every stored token as the new server names it (or does not)
					showStored((answer.tokens ?? []).map(function (token) {
						return Object.assign({}, token, { key: token.id, token: token.tokenMask, saved: true, probe: undefined, error: undefined });
					}));
					setNotice(answer.unidentified && answer.unidentified.length > 0
						? "有 " + answer.unidentified.length + " 个 token 不属于这台服务器，已标记为无法识别，不在对话的下拉里显示。"
						: "");
				}).catch(function (error) {
					// the address was not adopted: the box keeps what was typed, so the user can fix it
					setNotice("切换服务器失败：" + describe(error));
				}).finally(function () { setSwitching(false); });
			};
			var serverBox = e("div", { key: "server", className: "ovsu-server" }, [
				e("input", {
					type: "text", "aria-label": "OpenViking 服务器", placeholder: "http://127.0.0.1:1933",
					value: serverValue ?? "", spellCheck: false, disabled: switching,
					onChange: function (event) { onServerInput(event.target.value); },
				}),
				serverActionable ? e(Button, {
					key: "confirm", type: "button", className: "ovsu-button", onClick: confirmServer,
				}, "确定") : null,
				serverActionable ? e(Button, {
					key: "cancel", type: "button", className: "ovsu-button", onClick: cancelServer,
				}, "取消") : null,
			].filter(Boolean));
			// What the address governs, said before the user changes it: the
			// tokens set up here, and not the "默认" choice, which is dmp's own
			// and goes on reading ovcli.conf.
			var serverNote = switching
				? "正在请这台服务器识别每个 token 的账户…"
				: "修改url仅对插件内设置的token生效（“默认”选项仍使用ovcli.conf中的配置）";
			var children = [
				e("h4", { key: "title", className: "ovsu-title" }, "OpenViking 账户"),
				serverBox,
				e("p", { key: "server-note", className: "ovsu-server-note" }, serverNote),
			];
			// the page-level message stands on its own, between the heading and the rows
			if (notice) {
				children.push(e("p", { key: "notice", className: "ovsu-notice", role: "status" }, notice));
			}
			rows.forEach(function (row) {
				var state = probeState(row);
				children.push(e("div", { key: row.key, className: "ovsu-row" }, [
					e("input", {
						key: "name", type: "text", placeholder: "名称（可选）", "aria-label": "名称",
						// a name may be typed before the token is known: it is saved with the token
						value: row.name, disabled: false,
						onChange: function (event) { onNameInput(row, event.target.value); },
					}),
					e("input", {
						key: "token", type: "text", placeholder: "粘贴 OpenViking token", "aria-label": "token",
						value: row.token, readOnly: row.saved, spellCheck: false,
						onChange: function (event) { onTokenInput(row, event.target.value); },
					}),
					e("span", { key: "state", className: stateClass(state) }, stateText(state)),
					e(Button, {
						key: "remove", type: "button", className: "ovsu-button", "aria-label": "删除",
						onClick: function () { void remove(row); },
					}, "删除"),
				]));
			});
			if (rows.length === 0) children.push(e("p", { key: "empty", className: "ovsu-empty" }, "还没有添加 token。"));
			children.push(e("div", { key: "add", className: "ovsu-add" }, e(Button, { type: "button", className: "ovsu-button", onClick: add }, "添加 token")));
			// said after the button, where the user is about to add one
			children.push(e("p", { key: "verify-hint", className: "ovsu-hint" }, "token 需通过服务器校验后才会保存。"));
			return e("div", { className: "ovsu-settings" }, children);
		}
		//#endregion

		//#region composer selector
		// The composer slot gives its components the conversation's session id
		// (part of the session standard props). The session service itself is
		// reached through the plugin's context, bound in apply(), the way DSH's
		// own permission control does it.
		//
		// The browser half holds no session log: a real Session carries its
		// events in a private `eventSource` and offers no `events` array and no
		// `ownEvents()`. So the choice is not read back off the log here. The
		// host folds each conversation's /ov-su commands into a projection
		// (lib/projection.js), and the selector subscribes to that, exactly as
		// DSH's permission picker subscribes to its `permissions` projection.
		//
		// Two names are written here rather than imported, this being a separate
		// bundle: the command's name and the projection's key. Each is part of
		// what the host reads or writes, and a test holds this copy to the one
		// in lib/selection.js.
		var boundRemote;
		var boundSessions;
		/** Key of the host projection carrying a conversation's choice; the same name as in lib/selection.js. */
		var PROJECTION_KEY = "openvikingSu";
		/** The command a choice is sent as; the same name as in lib/selection.js. */
		var COMMAND_NAME = "ov-su";
		/** Reads the stored tokens into the open menu again; set by the selector while it is mounted. */
		var refreshTokens = null;
		/**
		 * The projection face of a conversation's account choice.
		 *
		 * A face is stable per key for as long as the Session lives, so it is
		 * safe to subscribe to. Before the conversation is materialized there is
		 * no Session, and so no face: the caller then shows the default account.
		 *
		 * @param session - the live session a composer belongs to, or undefined.
		 * @returns `{ subscribe, getSnapshot }`, or undefined without a Session.
		 */
		function choiceFace(session) {
			var projections = session && session.projections;
			if (!projections || typeof projections.faceOf !== "function") return undefined;
			return projections.faceOf(PROJECTION_KEY);
		}
		/** The token id a conversation chose, or "" for the default account. */
		function projectedChoice(snapshot) {
			var value = snapshot && snapshot.currentValue;
			return typeof value === "string" ? value : "";
		}
		/** What the subscription reads before there is a Session to project: the default account. */
		var NO_CHOICE = Object.freeze({ currentValue: "" });
		/** `getSnapshot` must answer the same reference until the value changes, as React's contract demands. */
		function noChoice() { return NO_CHOICE; }
		/** Nothing to subscribe to and nothing to clean up, while there is no Session. */
		function noopSubscribe() { return function () {}; }
		/** The live session a composer belongs to, or undefined before it is materialized. */
		function liveSession(sessionId) {
			var binding = boundSessions && boundSessions.binding && boundSessions.binding(sessionId);
			return binding && binding.session;
		}
		function OvTokenSelect(props) {
			var e = React.createElement;
			var sessionId = props.sessionId;
			var session = liveSession(sessionId);
			var openState = React.useState(false);
			var open = openState[0];
			var setOpen = openState[1];
			var tokensState = React.useState([]);
			var tokens = tokensState[0];
			var setTokens = tokensState[1];
			// The choice lives in the host's projection and nowhere else: what the
			// trigger shows is what the host last stated, and it follows a change
			// made anywhere — here, before the conversation was reopened, or on a
			// reconnect. (A copy kept in this component's state went stale, and
			// a copy set ahead of the host claimed a choice the log did not hold.)
			var face = choiceFace(session);
			var chosen = React.useSyncExternalStore(
				face ? face.subscribe : noopSubscribe,
				face ? face.getSnapshot : noChoice,
			);
			var saved = projectedChoice(chosen);
			React.useEffect(function () {
				var active = true;
				var timer;
				// Read the stored tokens into the menu. The host face appears some
				// time after the composer mounts, so until it is there this looks
				// again; once the list has arrived it does not poll.
				var load = function () {
					var remote = boundRemote && boundRemote.openvikingSu;
					if (!active) return;
					if (!remote || typeof remote.list !== "function") {
						// a failed mount will not mend itself: the selector simply stays away
						if (mountFailure) return;
						timer = setTimeout(load, CONNECT_RETRY_MS);
						return;
					}
					call(remote, "list").then(function (list) {
						if (active) setTokens(list);
					}).catch(function () { /* not up yet: look again shortly */ timer = setTimeout(load, 1000); });
				};
				load();
				// Kept for the trigger: reads the stored tokens again, resolved
				// once the fresh list is on the page. It stops with the component.
				refreshTokens = function () {
					if (!active) return Promise.resolve();
					var remote = boundRemote && boundRemote.openvikingSu;
					if (!remote || typeof remote.list !== "function") return Promise.resolve();
					return call(remote, "list").then(function (list) {
						if (active) setTokens(list);
					}).catch(function () { /* the list there is stays; the menu opens on it */ });
				};
				return function () { active = false; clearTimeout(timer); refreshTokens = null; };
			}, []);
			var options = selectOptions(tokens);
			if (options.length <= 1) return null;
			var selected = options.find(function (option) { return option.id === saved; });
			// The account this conversation is actually sent as. The host treats a
			// chosen token that names no account as no choice at all — it was
			// issued by another server, or has been removed — and sends the
			// conversation as the default. The trigger, the tick in the menu and
			// the click that means "keep this" all read this one value, so the
			// page never says "默认" in one place while marking another row.
			var current = selected ? saved : "";
			var label = selected ? selected.label : DEFAULT_LABEL;
			var choose = function (id) {
				setOpen(false);
				// Nothing to do when the account in use is the one clicked —
				// unless the conversation's log still names a token that is no
				// good. The trigger reads "默认" then, so choosing "默认" must
				// put that in the log; left as it is, the conversation would
				// quietly switch back the moment that token could be named again.
				if (id === current && !(id === "" && saved !== "")) return;
				var live = liveSession(sessionId);
				if (!live) return;
				// The trigger is not moved here. The host writes the command into
				// the conversation's log and projects the choice from there; the
				// subscription above repaints the trigger when that lands, so the
				// page never shows a choice the log does not hold.
				live.command("/" + COMMAND_NAME + " " + id).catch(function () { /* the choice was not recorded; the host's projection stands */ });
			};
			// The selector stays mounted for as long as the conversation is, and a
			// token may be added in Settings meanwhile. Nothing pushes that from
			// the host (that needs DSH's generated event registration), so the list
			// is read again whenever the menu is opened. The menu opens only once
			// that read has settled: it never opens on the old list to change it
			// under the user's pointer. Closing is immediate.
			var toggle = function () {
				if (open) {
					setOpen(false);
					return;
				}
				Promise.resolve(refreshTokens ? refreshTokens() : undefined).then(function () {
					setOpen(true);
				});
			};
			return e(Menu, {
				open: open,
				items: options.map(function (option) { return { id: option.id ?? "", label: option.label }; }),
				selectedId: current,
				onSelect: choose,
				onClose: function () { setOpen(false); },
				side: "top",
				portal: true,
				anchor: e("button", {
					type: "button", className: "ovsu-trigger", "aria-haspopup": "menu", "aria-expanded": open,
					title: "本对话使用的 OpenViking 账户",
					onClick: toggle,
				}, [
					e("span", { key: "label", className: "ovsu-trigger-label" }, label),
					e(IconChevronDownOutlineRegular, { key: "chevron", className: "ovsu-chevron" + (open ? " ovsu-chevron--open" : "") }),
				]),
			});
		}
		//#endregion

		/** Services the browser half needs: the slot registry, the locale service, the host and the sessions. */
		var inject = ["slots", "locale", "remote", "sessions"];

		/** Locale namespace of the texts the browser half contributes. */
		var NS = "dsh-openviking-su";
		/** Simplified Chinese dictionary (the key set every other locale must cover). */
		var zh = { "settings.nav": "OpenViking 账户" };
		/** English dictionary, checked against the zh key set. */
		var en = { "settings.nav": "OpenViking Accounts" };

		//#region host face
		/**
		 * The plugin's host face as the browser sees it.
		 *
		 * The browser reaches a host service only through a namespace that the
		 * gateway mounts from a list of method descriptors. DSH's own packages
		 * have those descriptors generated; a hand-written one has the same
		 * shape, which is public (`InvocationDescriptor` in the Typert protocol).
		 */
		var SERVICE = "openvikingSu";
		/**
		 * A codec that passes values through. The browser side only checks that
		 * the mode is strict; the schema itself is applied on the host.
		 *
		 * @param typeSymbol - stable name of the value, for diagnostics.
		 * @returns one strict codec.
		 */
		function strictCodec(typeSymbol) {
			return {
				mode: "strict",
				typeSymbol: typeSymbol,
				create: function () {
					return { safeParse: function (value) { return { success: true, data: value }; } };
				},
			};
		}
		/** One method of the host face. */
		function method(name, parameters) {
			var id = SERVICE + "/" + name;
			return {
				id: "dsh-openviking-su#" + id,
				service: SERVICE,
				namespace: SERVICE,
				method: name,
				invocation: { kind: "direct" },
				parameters: parameters.map(function (parameter) {
					return { name: parameter, wire: parameter, source: "json", codec: strictCodec("dsh-openviking-su#" + id + ":" + parameter) };
				}),
				result: strictCodec("dsh-openviking-su#" + id + ":result"),
			};
		}
		/** The methods the host publishes, by name and parameter names. */
		var HOST_FACE = [
			method("list", []),
			method("probe", ["token"]),
			method("save", ["record"]),
			method("rename", ["id", "name"]),
			// "remove" is a method of the gateway's namespace service itself, so this one is named differently
			method("deleteToken", ["id"]),
			method("getServer", []),
			method("setServer", ["baseUrl"]),
		];
		var CONTRIBUTION = { package: SERVICE, descriptors: HOST_FACE };
		/** Why the host face could not be mounted, once that is known for certain. */
		var mountFailure;
		/**
		 * Mount the host face on the browser's remote service.
		 *
		 * Must run in a context that has `remote`. Once mounted, the namespace
		 * is the service named `remote.openvikingSu`.
		 *
		 * A failed mount is final for this page: its reason is kept, so the
		 * components can show it instead of waiting for a host face that will
		 * never come.
		 *
		 * @param ctx - a context with `remote`.
		 * @returns whether the host face is mounted.
		 */
		async function mountHostFace(ctx) {
			var remote = ctx.remote;
			if (!remote || typeof remote.$mount !== "function") return false;
			try {
				await remote.$mount(CONTRIBUTION);
				return true;
			} catch (error) {
				mountFailure = describe(error);
				console.warn("[dsh-openviking-su] 无法连接宿主端：", error);
				return false;
			}
		}
		/**
		 * The mounted host face, or undefined until it is available.
		 *
		 * @param ctx - the plugin's context.
		 * @returns the namespace service, or undefined.
		 */
		function hostFace(ctx) {
			return typeof ctx.get === "function" ? ctx.get("remote." + SERVICE) : undefined;
		}
		//#endregion

		function apply(ctx) {
			var style = document.createElement("style");
			style.dataset.pluginCss = "dsh-openviking-su";
			style.textContent = CSS;
			document.head.appendChild(style);
			ctx.effect(function () {
				return function () { document.head.removeChild(style); };
			}, "dsh-openviking-su: styles");

			// The section's menu entry takes its text from the locale service, so
			// the dictionaries come first and the label is looked up lazily.
			ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }); }, NS + ": dictionaries");
			var t = ctx.locale.bind(NS);

			// The host face is mounted once the remote service exists. Its
			// methods are looked up on every call, because the namespace
			// appears only after the mount and leaves when the host disconnects.
			ctx.effect(function () {
				return ctx.inject(["remote"], function (remoteCtx) {
					var active = true;
					mountHostFace(remoteCtx).catch(function () { /* already reported to the console */ });
					return function () { active = false; };
				});
			}, "dsh-openviking-su: host face");
			boundRemote = {
				get openvikingSu() { return hostFace(ctx); },
			};
			boundSessions = {
				get binding() { return ctx.sessions && ctx.sessions.binding.bind(ctx.sessions); },
			};

			ctx.slots.inject("settings.section", function () {
				return ctx.slots.register({
					name: "settings.section",
					id: "dsh-openviking-su",
					order: 70,
					locale: NS,
					label: function () { return t("settings.nav"); },
					inject: function () { return { remote: boundRemote }; },
				}, OvSettingsSection);
			});

			ctx.slots.inject("conversation.input.right", function () {
				return ctx.slots.register({ name: "conversation.input.right", id: "dsh-openviking-su" }, OvTokenSelect);
			});
		}

		exports.apply = apply;
		exports.inject = inject;
		// exposed for the host-side parity test
		// the contribution is exposed so a test can bring the host face back the way a reconnect does
		exports.__contribution = CONTRIBUTION;
		// projectionKey and commandName are exposed so a test holds them to the ones the host registers and reads under: the two halves are loaded separately and share no module
		exports.__helpers = { probeState: probeState, selectOptions: selectOptions, selectLabel: selectLabel, debounce: debounce, projectionKey: PROJECTION_KEY, commandName: COMMAND_NAME, timings: { probeWaitMs: PROBE_WAIT_MS, probeTimeoutMs: PROBE_TIMEOUT_MS, connectRetryMs: CONNECT_RETRY_MS } };
		return module.exports;
	},
});
