/**
 * 总编辑常驻右栏（A 期,可用版）:发消息 → chat:turn;工具进度经 SSE chat 事件实时滚动;
 * 回复带卡片(cards.tsx 精选渲染)。conversation_id 延续同一会话。
 * useChatSend:任意视图把 brief 派进对话(与 vanilla sendChat 同语义)。
 */
import { useEffect, useRef, useState } from "react";
import { ChatMarkdown } from "./markdown";
import { HandOffButton } from "../views/HandOffButton";
import { CHIEF_PREFILL_EVENT, WRITING_STATUSES } from "../views/hand-off";
import { invoke, subscribeEvents } from "../transport";
import { confirmDialog, toast } from "../ui";
import { ChatCard, type ChatCardShape } from "./cards";
import { buildTurnContext, type ViewSnapshot } from "./view-context";
import type { Route } from "../App";
import { parseChatTurnResponse } from "./response";
import {
  decideRecovery,
  readPendingTurn,
  writePendingTurn,
  clearPendingTurn,
  randomId,
  type TurnStatusView,
} from "./turn-recovery";
import { EMPTY_STREAM, applyDelta, clearStream, parseDeltaFrame, startStream } from "./delta-stream";
import {
  DEFAULT_CHAT_MODEL,
  groupModelOptions,
  modelTriggerLabel,
  parseModelOptions,
  readModelChoice,
  writeModelChoice,
  type ChatModelOption,
} from "./model-choice";
import {
  conversationGroups,
  conversationHint,
  decideConversationSwitch,
  decideFollowupRefresh,
  type ConversationSummary,
} from "./conversation-list";
import { PickerButton } from "../picker";
import { renameConversationDialog } from "./conversation-rename";
import { useRevisionFocus, getFocus, setProposal, clearFocus } from "../revision";
import { useScrollPin } from "./use-scroll-pin";

interface Msg {
  role: "user" | "assistant";
  text: string;
  cards?: ChatCardShape[];
  /** 气泡下面的一行灰字（中止提示等），不进模型上下文 */
  note?: string;
  /** user 侧的系统消息（后台任务回报）——不画成用户气泡，见 SYSTEM_MSG_LABEL */
  origin?: "system";
}

/** 系统消息的标头：一眼看出「这条不是我说的」 */
const SYSTEM_MSG_LABEL = "调研回报";

/** 三种气泡：用户（深色右对齐）/ 系统回报（虚线左沿）/ 总编辑（默认卡片） */
function msgClass(m: Msg): string {
  if (m.origin === "system") return "msg msg-system";
  return m.role === "user" ? "msg msg-user" : "msg";
}

/**
 * 每标签页一个 clientId（模块级随机，会话期驻内存）——turn 归属的命名空间：
 * 别的标签页拿到 turnId 也停不了本页的轮（对话控制面设计 §Phase 3）。
 */
const CLIENT_ID = tabClientId();

/** clientId 存 sessionStorage：刷新后还是同一个标签页，进行中那轮的停止按钮仍然归它 */
function tabClientId(): string {
  try {
    const saved = globalThis.sessionStorage?.getItem("autocrew.chat.clientId");
    if (saved) return saved;
    const id = randomId();
    globalThis.sessionStorage?.setItem("autocrew.chat.clientId", id);
    return id;
  } catch {
    return randomId();
  }
}

/** 中止 ≠ 取消：已投递的后台任务（封面、配图、深调研、成片）继续跑，文案不许暗示它们停了 */
const ABORT_NOTE = "已停。已投递的后台任务会继续跑，进度看对应卡片。";

export interface ChatDispatchReceipt {
  ok: boolean;
  actionId?: string;
  error?: string;
}

/** 派进对话的一条：纯文字，或「人话 + 结构化派活上下文」（v1.1 按钮派活） */
export type ChatMessageInput = string | { text: string; dispatch: Record<string, unknown> };

let sendImpl: (msg: ChatMessageInput) => Promise<ChatDispatchReceipt> = async () => ({
  ok: false,
  error: "总编辑还没准备好，请刷新页面后重试",
});

/** 视图层拿到"派活进对话"的入口(dock 挂载后生效) */
export function useChatSend(): (msg: ChatMessageInput) => Promise<ChatDispatchReceipt> {
  return (msg) => sendImpl(msg);
}

export function ChatDock(props: {
  contentContext?: { contentId: string };
  /** 用户正看着哪（壳给的路由/选中态）——随本轮 chat:turn 上报 */
  view?: ViewSnapshot;
  /** 卡片「在工作区打开」的落点（壳的 setRoute） */
  nav?: (route: Route) => void;
  /** 栏是否展开：从收起到展开时对话区直接贴底 */
  open?: boolean;
}) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  // view 每次 App 渲染都是新对象:用 ref 拿最新值，别把它塞进 sendImpl 的依赖里反复重注册
  const viewRef = useRef(props.view);
  viewRef.current = props.view;
  /** 没配模型钥匙：旧对话照常能看，只把输入框换成「去设置里填」（对话只走内置引擎，用你自己的钥匙） */
  const [keyMissing, setKeyMissing] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // SSE 订阅只注册一次（依赖表为空），里面要读的 busy 必须走 ref，否则永远是挂载那刻的 false
  const busyRef = useRef(busy);
  busyRef.current = busy;
  /** 已发出 chat:abort、等本轮 invoke 返回才解锁（服务端注册表也 busy 到 settle） */
  const [stopping, setStopping] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const turnIdRef = useRef<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [progress, setProgress] = useState<string[]>([]);
  /** 流式正文（SSE chat_delta）：只是「正在生成的样子」，invoke 返回后一律被响应全量覆盖 */
  const [stream, setStream] = useState(EMPTY_STREAM);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [convs, setConvs] = useState<ConversationSummary[]>([]);
  /** 列表拉不动时的红字：空列表和读取失败必须长得不一样，否则用户以为会话没了 */
  const [convsError, setConvsError] = useState("");
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>();
  // 自动切换在 effect 里跑，读的必须是最新的激活会话（与 viewRef 同一手法）
  const activeConvRef = useRef(activeConversationId);
  activeConvRef.current = activeConversationId;
  /**
   * 已经为哪篇稿件做过自动切换。初值 = 挂载时那篇（深链直达编辑器）——
   * 挂载那次由下面的启动 effect 负责，这里先认下，免得切换 effect 抢跑一次。
   * 只在真的换了稿件时才动，否则会盖掉用户在同一篇稿件下手动选的会话。
   */
  const handledContentRef = useRef<string | undefined>(props.contentContext?.contentId);
  const [contextTitle, setContextTitle] = useState("");
  const [contextWriting, setContextWriting] = useState(false);
  /** 可选模型档位（服务端给的真实清单）与当前选择；只有 >1 档时才显示切换器 */
  const [modelOptions, setModelOptions] = useState<ChatModelOption[]>([]);
  /** 清单拉不到时的红字——只有"引擎真的只有一档"才该让切换器消失，读取失败必须说出来 */
  const [modelError, setModelError] = useState("");
  const [modelChoice, setModelChoice] = useState<string>(DEFAULT_CHAT_MODEL);
  // sendImpl 的闭包不随 modelChoice 重注册——用 ref 读最新值（与 viewRef 同一手法）
  const modelChoiceRef = useRef(modelChoice);
  modelChoiceRef.current = modelChoice;
  const focus = useRevisionFocus();
  /** 刷新后重新挂上的进行中轮次：本页没有它的 invoke 返回，靠轮询收尾 */
  const reattachedRef = useRef(false);

  // 有没有配模型钥匙：挂载时、每换一页查一次（从设置页填完回来就恢复对话）
  const route = props.view?.route;
  useEffect(() => {
    void invoke("settings:get").then((r) => {
      if (r.ok) setKeyMissing((r.data as { configured?: boolean } | undefined)?.configured === false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  useEffect(() => {
    void invoke("chat:model_options").then((r) => {
      // 拉不到 ≠ 只有一档：静默隐藏会让人以为「模型不能切了」，把原因摆出来（对话照常走缺省档）
      if (!r.ok) {
        setModelError(r.error ?? "模型清单读取失败");
        return;
      }
      setModelError("");
      const options = parseModelOptions(r);
      setModelOptions(options);
      setModelChoice(readModelChoice(options));
    });
  }, []);

  useEffect(() => {
    const id = props.contentContext?.contentId;
    if (!id) {
      setContextTitle("");
      return;
    }
    let active = true;
    const read = () => void invoke("content:get", { id }).then((result) => {
      if (!active) return;
      const content = (result as unknown as { content?: { title?: string; status?: string } }).content;
      setContextTitle(result.ok ? (content?.title ?? id) : id);
      // 稿子开着时阶段会变（认稿、交剪辑）：「交给 X 写 / 看」跟着变，不让人点到服务端拒的那一个
      if (result.ok) setContextWriting(Boolean(content?.status && WRITING_STATUSES.has(content.status)));
    });
    read();
    const poll = window.setInterval(read, 10_000);
    window.addEventListener("focus", read);
    return () => { active = false; window.clearInterval(poll); window.removeEventListener("focus", read); };
  }, [props.contentContext?.contentId]);

  // 「交给总编辑写」：指令填进输入框，不自动发送（spec 2026-10-15 §B 边界：只配了钥匙的人）
  useEffect(() => {
    const on = (e: Event) => setInput((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener(CHIEF_PREFILL_EVENT, on);
    return () => window.removeEventListener(CHIEF_PREFILL_EVENT, on);
  }, []);

  /** 失败回 null（不是空数组）——调用方据此保住现有列表，不把一次网络抖动渲染成"没有会话" */
  const listConversations = async (): Promise<ConversationSummary[] | null> => {
    const r = await invoke("conversations:list");
    if (!r.ok) {
      setConvsError(r.error ?? "会话列表读取失败");
      return null;
    }
    setConvsError("");
    return (r as unknown as { data: { conversations: ConversationSummary[] } }).data.conversations ?? [];
  };

  const refreshConversations = async (): Promise<void> => {
    const list = await listConversations();
    if (list) setConvs(list);
  };

  // 会话延续(D 期前缺口):启动加载最近会话(含卡片回放),历史可切换
  const loadConversation = async (id: string) => {
    const r = await invoke("conversations:get", { id });
    if (!r.ok) return toast(r.error ?? "这段会话打开失败");
    const d = (r as unknown as { data: { messages: Array<{ role: "user" | "assistant"; content: string; cards?: ChatCardShape[]; origin?: "system" }> } }).data;
    // 切到别的会话才强制贴底；同一会话的自动刷新（调研回报、断线恢复）保留读者的滚动位置
    if (id !== activeConvRef.current) scrollPin.pin();
    setActiveConversationId(id);
    setMsgs(
      d.messages
        .map((m) => ({
          role: m.role,
          text: m.content,
          cards: (m.cards ?? []).filter((c) => c.type !== "revision_proposal"),
          ...(m.origin === "system" ? { origin: "system" as const } : {}),
        }))
        .filter((m) => m.text.trim() || (m.cards?.length ?? 0) > 0),
    );
  };
  /**
   * 打开稿件 → 右栏落到这篇稿件名下的会话（软绑定）。判定是纯函数,这里只接线。
   * 每次现拉一次列表：刚聊完那轮新建的会话可能还没进 convs,凭旧列表会把「聊过」误判成没聊过。
   * notify=false 用于挂载那次——刚进来就弹提示是噪音。
   */
  const applyContentSwitch = async (contentId: string, notify: boolean) => {
    const list = await listConversations();
    if (list === null) return; // 列表拉不动就别动会话：切错窗口比不切更伤
    // 拉列表这会儿用户又翻到了别的稿件：让位给后来的那次，别把窗口切回旧稿件
    if (handledContentRef.current !== contentId) return;
    setConvs(list);
    const decision = decideConversationSwitch({
      list,
      contentId,
      ...(activeConvRef.current ? { activeId: activeConvRef.current } : {}),
    });
    if (decision.action === "stay") return;
    if (decision.action === "load") {
      await loadConversation(decision.id);
      if (notify) toast("已切到这篇稿件的会话");
      return;
    }
    // 这篇还没聊过：进新会话空状态,首条消息发出时才建会话并绑定。
    // 静默——头部「当前稿件」那行已经说清在哪篇上了
    setActiveConversationId(undefined);
    setMsgs([]);
  };

  /**
   * 断线恢复（设计 §Phase 3）：挂载/SSE 重连时先重载会话，再看本地有没有记着一轮没收尾的 turn。
   * 三态各有明确出口，绝不假装「还在跑」——服务端重启后 turn_status 就是 unknown。
   */
  const recoverPendingTurn = async () => {
    // turnIdRef 有值 = 本标签页正跑着一轮，那一轮由 invoke 返回收尾，不归恢复管（重新挂上的除外）
    const pending = readPendingTurn();
    if (!pending || (turnIdRef.current && !reattachedRef.current)) return;
    const r = await invoke("chat:turn_status", { turn_id: pending.turnId });
    if (!r.ok) return; // 查不动就保留 pending，下次重连再查
    const view = ((r as unknown as { data?: TurnStatusView }).data ?? { status: "unknown" }) as TurnStatusView;
    const decision = decideRecovery(pending, view);
    if (pollRef.current) clearTimeout(pollRef.current);
    if (decision.action === "reload") {
      clearPendingTurn();
      setRecoveryNotice("");
      if (reattachedRef.current) {
        reattachedRef.current = false;
        turnIdRef.current = null;
        setBusy(false);
      }
      if (decision.conversationId) await loadConversation(decision.conversationId);
      void refreshConversations();
      return;
    }
    if (decision.action === "lost") {
      clearPendingTurn();
      if (reattachedRef.current) { reattachedRef.current = false; turnIdRef.current = null; setBusy(false); }
    } else {
      // 刷新后重新挂上：停止按钮可用（clientId 存在 sessionStorage，仍归本标签页）
      if (!turnIdRef.current || reattachedRef.current) {
        reattachedRef.current = true;
        turnIdRef.current = pending.turnId;
        setBusy(true);
      }
      // 还在跑：本页不是发起方，拿不到 invoke 返回——只能轮询到它收尾，
      // 否则「上一轮还在跑」会一直挂在那里，用户永远等不到结果
      pollRef.current = setTimeout(() => void recoverPendingTurn(), 3000);
    }
    setRecoveryNotice(decision.notice);
  };

  useEffect(() => () => {
    if (pollRef.current) clearTimeout(pollRef.current);
  }, []);

  useEffect(() => {
    void (async () => {
      const contentId = props.contentContext?.contentId;
      if (contentId) {
        // 深链直达编辑器：挂载就带着稿件时按绑定落位,不先跳去一段无关会话再被切走
        await applyContentSwitch(contentId, false);
      } else {
        const list = await listConversations();
        if (list) setConvs(list);
        if (list && list.length > 0) await loadConversation(list[0].id);
      }
      await recoverPendingTurn();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 换稿件就换会话。busy 时不切（不打断进行中的一轮）——busy 进依赖表,
   * 本轮 settle 后这个 effect 会带着当时最新的 contentId 再跑一次,把切换补上。
   */
  useEffect(() => {
    const id = props.contentContext?.contentId;
    if (!id) return; // 看板/增长面板等非稿件视图：会话不动
    if (id === handledContentRef.current || busy) return;
    handledContentRef.current = id;
    void applyContentSwitch(id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.contentContext?.contentId, busy]);

  const send = async (input: ChatMessageInput): Promise<ChatDispatchReceipt> => {
    const text = typeof input === "string" ? input : input.text;
    const dispatch = typeof input === "string" ? undefined : input.dispatch;
    const message = text.trim();
    if (!message) return { ok: false, error: "消息不能为空" };
    if (busy) return { ok: false, error: "总编辑正在处理上一项任务，请等它受理后再派" };
    setMsgs((m) => [...m, { role: "user", text: message }]);
    scrollPin.pin();
    setInput("");
    setBusy(true);
    setStopping(false);
    setRecoveryNotice("");
    if (pollRef.current) clearTimeout(pollRef.current); // 新一轮接管，恢复轮询让位
    setProgress([]);
    // turnId 客户端生成:中止靠它寻址,断线后也靠它认领本轮结果
    const turnId = randomId();
    turnIdRef.current = turnId;
    setStream(startStream(turnId)); // 本轮之后到达的 chat_delta 才收，别的 turn 一律丢弃
    writePendingTurn({ turnId, ...(activeConversationId ? { conversationId: activeConversationId } : {}) });
    // 视图上下文（设计 §Phase 3）:稿件/修改焦点 + 用户正看着哪一页——服务端还会过一道白名单
    const focusNow = getFocus();
    const ctx = buildTurnContext({
      ...(viewRef.current ? { view: viewRef.current } : {}),
      ...(props.contentContext ? { contentId: props.contentContext.contentId } : {}),
      ...(focusNow ? { focus: focusNow } : {}),
    });
    // 缺省档不带 model_choice：默认路径的 payload 与切换器上线前逐字一致
    const choice = modelChoiceRef.current;
    const r = await invoke("chat:turn", {
      message,
      turn_id: turnId,
      client_id: CLIENT_ID,
      ...(activeConversationId ? { conversation_id: activeConversationId } : {}),
      ...(ctx ? { context: ctx } : {}),
      ...(choice && choice !== DEFAULT_CHAT_MODEL ? { model_choice: choice } : {}),
      // 按钮派活：气泡是人话，选题编号等结构化上下文单独传（v1.1）
      ...(dispatch ? { dispatch } : {}),
    });
    // invoke 返回 = 本轮真的 settle 了（服务端注册表同刻解锁）——停止按钮与输入框在这里一起解锁
    setBusy(false);
    setStopping(false);
    turnIdRef.current = null;
    clearPendingTurn();
    setProgress([]);
    // 事实源规则：响应到达 = 流式气泡下岗，回复以下面 setMsgs 的完整内容为准（全量覆盖）
    setStream(clearStream());
    if (!r.ok) {
      setMsgs((m) => [...m, { role: "assistant", text: "出错了：" + (r.error ?? "未知错误") }]);
      // needsSetup = 还没有可用的主端点：这不是「这条线坏了」，是「还没配」——右栏换成去设置填钥匙的那一句
      if ((r as { needsSetup?: boolean }).needsSetup) setKeyMissing(true);
      return { ok: false, error: r.error ?? "未知错误" };
    }
    const parsed = parseChatTurnResponse(r);
    if (parsed.conversationId) setActiveConversationId(parsed.conversationId);
    const proposalCard = parsed.cards.find((c) => c.type === "revision_proposal");
    if (proposalCard) {
      const pd = proposalCard.data as unknown as {
        contentId: string;
        scope: "selection" | "draft";
        feedback?: string;
        title?: string;
        body?: string;
        span?: string;
      };
      const f = getFocus();
      setProposal({
        contentId: pd.contentId,
        scope: pd.scope,
        ...(pd.feedback ? { feedback: pd.feedback } : {}),
        ...(pd.title !== undefined ? { title: pd.title } : {}),
        ...(pd.body !== undefined ? { body: pd.body } : {}),
        ...(pd.span !== undefined ? { span: pd.span } : {}),
        ...(f?.selection ? { selection: f.selection } : {}),
      });
    }
    // 总编辑自己退出了修改模式（clear_revision_focus）——store 跟着退，否则焦点会一直劫持后续对话
    if (parsed.cards.some((c) => c.type === "focus_cleared")) clearFocus();
    const visibleCards = parsed.cards.filter((c) => c.type !== "revision_proposal");
    setMsgs((m) => [
      ...m,
      {
        role: "assistant",
        text: parsed.reply,
        cards: visibleCards,
        ...(parsed.stopReason === "aborted" ? { note: ABORT_NOTE } : {}),
      },
    ]);
    void refreshConversations();
    return { ok: true, ...(parsed.actionId ? { actionId: parsed.actionId } : {}) };
  };

  /** 停止：只停对话编排，不取消已投递的后台任务。以本轮 invoke 返回解锁。 */
  const stopTurn = async () => {
    const turnId = turnIdRef.current;
    if (!turnId || stopping) return;
    setStopping(true);
    const r = await invoke("chat:abort", { turn_id: turnId, client_id: CLIENT_ID });
    // 已经停完/没找到都是幂等成功；真失败（如归属不符）要说出来，并把按钮放回去
    if (!r.ok) {
      setStopping(false);
      toast(r.error ?? "停止失败");
    }
  };

  /** 删任意一段（浮层里每行都能删）。只有删掉的正是当前那段时才换会话——删别人不该把用户踢走 */
  const deleteConversationById = async (id: string) => {
    if (busy) return;
    const target = convs.find((c) => c.id === id);
    const yes = await confirmDialog({
      title: "删除这段会话？",
      body: `“${target?.title ?? "这段会话"}”的聊天记录会从本机删除，稿件和选题不会受影响。`,
      confirmLabel: "删除会话",
      danger: true,
    });
    if (!yes) return;
    const r = await invoke("conversations:delete", { id });
    if (!r.ok) return toast(r.error ?? "删除失败");
    const list = await listConversations();
    if (list) setConvs(list);
    if (id === activeConversationId) {
      if (list && list.length > 0) await loadConversation(list[0].id);
      else {
        setActiveConversationId(undefined);
        setMsgs([]);
      }
    }
    toast("会话已删除；稿件和选题仍保留");
  };

  useEffect(() => {
    sendImpl = (msg) => send(msg);
    return () => {
      sendImpl = async () => ({ ok: false, error: "总编辑当前不可用" });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, activeConversationId, props.contentContext?.contentId]);

  // 工具进度(chat SSE):in-flight 时滚动展示「侦察员正在扫热榜…」
  // reconnect 是断线重连的合成事件:断线那几秒的结果不会补发,按恢复契约查一次 turn_status
  useEffect(
    () =>
      subscribeEvents((e) => {
        if (e.kind === "reconnect") {
          void recoverPendingTurn();
          return;
        }
        // 正文增量：turnId 过滤与 seq 去重都在 delta-stream 里判（本页只管渲染）
        if (e.kind === "chat_delta") {
          const frame = parseDeltaFrame(e.data);
          if (frame) setStream((s) => applyDelta(s, frame));
          return;
        }
        // 调研回报：后台任务回来了。判定是纯函数（decideFollowupRefresh），这里只接线
        if (e.kind === "chat_followup") {
          const decision = decideFollowupRefresh({
            conversationId: e.data.conversationId,
            ...(activeConvRef.current ? { activeId: activeConvRef.current } : {}),
            busy: busyRef.current,
          });
          if (decision.action === "reload") void loadConversation(decision.id);
          else if (decision.action === "notify") {
            void refreshConversations();
            toast("总编辑回报了调研结果,在会话列表里");
          }
          return;
        }
        if (e.kind !== "chat") return;
        const label = typeof e.data.label === "string" ? e.data.label : "";
        const phase = e.data.phase;
        if (phase === "start" && label) setProgress((p) => [...p.slice(-2), label]);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // 贴底跟随：用户往上翻就停，「↓ 有新内容」回到底部（规则在 scroll-pin.ts）
  const scrollPin = useScrollPin(bodyRef, [msgs, progress, stream.text], props.open ?? true);

  // 主通道/备用端点/自定义端点分组（清单本身低频变化，随渲染算即可）
  const modelGroups = groupModelOptions(modelOptions).map((g) => ({
    name: g.name,
    // 面板里的行尾灰字给档位（快/强）——组名已经说清是哪个端点了
    items: g.options.map((o) => ({ id: o.id, label: o.model, ...(o.tier ? { hint: o.tier } : {}) })),
  }));

  const now = Date.now();
  const sessionGroups = conversationGroups(convs, now).map((g) => ({
    name: g.name,
    items: g.items.map((c) => ({
      id: c.id,
      label: c.title,
      hint: conversationHint(c, now),
      keywords: c.id,
      onDelete: () => void deleteConversationById(c.id),
      onRename: () => void renameConversationDialog(c.id, c.title).then((ok) => { if (ok) void refreshConversations(); }),
    })),
  }));
  const activeTitle = activeConversationId
    ? (convs.find((c) => c.id === activeConversationId)?.title ?? "当前会话")
    : "新会话";

  return (
    <div className="chat">
      <div className="chat-head mono">
        总编辑
        <span className="chat-head-actions">
          <PickerButton
            className="chat-session-picker"
            label={activeTitle}
            title="切换会话（每行右侧 × 删除）"
            disabled={busy || (convs.length === 0 && !convsError)}
            groups={sessionGroups}
            value={activeConversationId}
            onPick={(id) => void loadConversation(id)}
            align="right"
            searchPlaceholder="搜会话标题…"
            empty="还没有会话——说句话就开始"
            error={convsError}
          />
          <button
            className="chat-new"
            title="开新会话"
            disabled={busy}
            onClick={() => {
              setActiveConversationId(undefined);
              scrollPin.pin();
              setMsgs([]);
            }}
          >
            ＋
          </button>
        </span>
      </div>
      {focus ? (
        <div className="chat-context revision-focus" title={focus.contentId}>
          <span>正在改：{focus.scope === "selection" ? "选中这段" : "整篇"} · 说怎么改,不清楚我会反问,改完在编辑器收下</span>
          <button className="focus-x" title="退出修改" onClick={() => clearFocus()}>×</button>
        </div>
      ) : (
        props.contentContext && (
          <div className="chat-context" title={props.contentContext.contentId}>
            当前稿件：{contextTitle || "正在读取…"} · 修改建议会保存为新版本
            {contextTitle && <HandOffButton className="chat-copy-wb" contentId={props.contentContext.contentId} mode={contextWriting ? "write" : "look"} />}
          </div>
        )
      )}
      <div className="chat-body-wrap">
      <div className="chat-body" ref={bodyRef}>
        {msgs.length === 0 && (
          <p className="muted">
            跟总编辑说话就是派活：「找选题」「校准受众画像」「搜一下 XX」「用《…》写一篇公众号」。
          </p>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={msgClass(m)}>
            {/* 系统消息（后台任务回报）不画成用户气泡：回看时不该以为这话是自己说的 */}
            {m.origin === "system" && <p className="muted mono">{SYSTEM_MSG_LABEL}</p>}
            {/* 「已处理」过程块在最终回复之上（v1.2，与主流 agent 一致） */}
            {(m.cards ?? []).filter((c) => c.type === "agent_worklog").map((c, j) => <ChatCard key={`w${j}`} card={c} />)}
            {m.text &&
              (m.role === "user" && m.origin !== "system" ? (
                <p>{m.text}</p>
              ) : (
                // 总编辑回复渲染 markdown(与编辑器预览同栈)——裸 ** 不再示人
                <ChatMarkdown text={m.text} />
              ))}
            {(m.cards ?? []).filter((c) => c.type !== "agent_worklog").map((c, j) => (
              <ChatCard key={j} card={c} {...(props.nav ? { nav: props.nav } : {})} />
            ))}
            {m.note && <p className="muted">{m.note}</p>}
          </div>
        ))}
        {recoveryNotice && <p className="muted run-line">{recoveryNotice}</p>}
        {/* 流式气泡：视觉与最终回复一致（同一套 markdown 渲染），不做打字机动画 */}
        {busy && stream.text && (
          <div className="msg">
            <ChatMarkdown text={stream.text} />
          </div>
        )}
        {busy && (
          <div className="msg">
            {stopping ? (
              <p className="muted">正在停…（已投递的后台任务会继续跑）</p>
            ) : stream.done ? (
              <p className="muted">整理回复中…</p>
            ) : progress.length === 0 ? (
              <p className="muted">{stream.text ? "总编辑正在说…" : "总编辑在想…"}</p>
            ) : (
              progress.map((p, i) => (
                <p key={i} className="muted run-line">
                  … {p}
                </p>
              ))
            )}
          </div>
        )}
      </div>
      {scrollPin.showJump && (
        <button className="chat-jump" aria-label="有新内容，回到底部" onClick={scrollPin.jumpToBottom}>
          ↓ 有新内容
        </button>
      )}
      </div>
      {keyMissing ? (
        // 没配钥匙：旧对话照常能看（spec §2.4），只把输入框换成去设置填钥匙
        <div className="chat-compose chat-nokey">
          <p className="muted">
            桌面助手可以直接用。要在这里聊天，请先到{" "}
            <a href="#" onClick={(e) => { e.preventDefault(); props.nav?.({ view: "settings", tab: "models" }); }}>设置 → 模型</a>
            {" "}配置内置聊天。
          </p>
        </div>
      ) : (
      <div className="chat-compose">
          <textarea
            className="chat-input"
            value={input}
            rows={2}
            placeholder={props.contentContext
              ? "说修改要求，如：开头更直接，删掉第三段（Enter 发送）"
              : "跟总编辑说…修改某篇稿前请先在看板打开它"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 输入法合成中(拼音未上屏)时回车只上屏候选,不发送——isComposing 拦住。
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <div className="chat-compose-bar">
            <div className="chat-controls">
            {/* 只有一档（或引擎没配）时不出现——没得选就不该占位置；但读取失败要留着并说原因 */}
            {(modelOptions.length > 1 || modelError) && (
              <PickerButton
                className="chat-model-picker"
                label={modelError ? "模型清单读不到" : modelTriggerLabel(modelOptions, modelChoice)}
                title={modelError || "这一轮对话用哪个模型"}
                disabled={busy}
                placement="up"
                groups={modelGroups}
                value={modelChoice}
                onPick={(id) => {
                  setModelChoice(id);
                  writeModelChoice(id);
                }}
                searchPlaceholder="搜模型…"
                error={modelError}
                footer="只影响总编辑对话；写稿 / 调研 / 复盘各走自己的专线"
              />
            )}
            </div>
            {busy ? (
              <button
                title="停止这一轮（已投递的后台任务会继续跑）"
                disabled={stopping || !turnIdRef.current}
                onClick={() => void stopTurn()}
              >
                {stopping ? "正在停…" : "停止"}
              </button>
            ) : (
              <button className="primary" onClick={() => void send(input)}>
                发送
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
