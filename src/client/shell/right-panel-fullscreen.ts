/**
 * 宿主右侧面板是否处于**全屏**，镜像到 `<body>` 的
 * `data-dsh-sidebar-fullscreen`。
 *
 * 这条状态早先直接写在 CSS 里：`body:has([data-sidebar-right-panel="fullscreen"])
 * .bottomPanel`。语义没错，代价错：`:has()` 的失效集合只能**向上**标脏，而 body
 * 是任何一次 DOM 变更的祖先，于是流式输出的每一帧都要重新求值这条规则、并把
 * `.bottomPanel` 的后代重新匹配一遍 —— 单次 DOM 变更的样式重算被抬到 40-51ms
 * （issue #1365 实测；同一页面删掉 `:has()` 规则后 1.6-4.2ms）。layout.css 当年
 * 因为同样的原因把 `:has()` 换成了 `[data-dsh-center-col]` 标签，这里走同一条路。
 *
 * 镜像而不自建状态：宿主的 `data-sidebar-right-panel` 是**唯一权威**（普通态
 * `"push"`、全屏态 `"fullscreen"`，被保留的会话还会留下不可见的副本）。本模块
 * 只镜像当前会话的面板；会话或面板归属未知时仍按全屏标记判断。
 *
 * 观察面刻意只取**属性变更**：`attributeFilter` 在事件产生前就过滤掉其它属性，
 * 别的属性再怎么变都不产生回调。进入/退出全屏正是宿主在同一个面板元素上翻属性
 * 值，这是唯一的热路径。面板元素的整体挂载/卸载不在观察面上 —— 宿主为保留的
 * 会话保留面板副本（实测元素不随会话切换消失）；真要漏一次，下一次属性变更或
 * 插件重新激活时的初次读取会纠正它。
 */

/** 宿主面板的态属性（普通态 `push`、全屏态 `fullscreen`）。 */
const HOST_PANEL_ATTR = 'data-sidebar-right-panel'
const HOST_SESSION_ATTR = 'data-sidebar-right-session'

/** 全屏态选择器：与原 `body:has(...)` 规则的参数逐字一致。 */
const FULLSCREEN_SELECTOR = `[${HOST_PANEL_ATTR}="fullscreen"]`

/** 本模块写到 `<body>` 上的标签（sidebar.module.css 据此收起工作台）。 */
export const FULLSCREEN_BODY_ATTR = 'data-dsh-sidebar-fullscreen'

/**
 * 判断某个带 `data-sidebar-right-panel="fullscreen"` 的元素当前是否**真的在屏幕上展开**。
 *
 * 窄屏 / 移动端收起右侧面板时，宿主可能把面板元素隐藏（`display: none`、`visibility: hidden`、
 * `hidden` / `aria-hidden`、宽度归零、移出视口）或直接卸载，而 `data-sidebar-right-panel`
 * 属性本身并未翻回 `"push"`。只查属性存在会把 `<body data-dsh-sidebar-fullscreen>` 锁死，
 * 导致底部工作台永远被 CSS 藏在屏幕外。
 *
 * 兼容无布局引擎的测试环境（jsdom）：只有当文档根元素确实有布局宽度时，才用 `getBoundingClientRect`
 * 的非零尺寸与视口相交判定隐藏。
 */
function isElementVisible(element: Element): boolean {
  if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true')
    return false
  if (element.closest('[hidden], [aria-hidden="true"]') !== null)
    return false
  const view = element.ownerDocument.defaultView
  if (view !== null) {
    const style = view.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden')
      return false
  }
  const rect = element.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    const vw = view?.innerWidth ?? 0
    const vh = view?.innerHeight ?? 0
    if (vw > 0 && vh > 0 && (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0 || rect.top >= vh))
      return false
    return true
  }
  const rootRect = element.ownerDocument.documentElement?.getBoundingClientRect()
  // Real browsers always give <html> a non-zero width; a 0x0 panel there is collapsed/hidden.
  if (rootRect !== undefined && rootRect.width > 0)
    return false
  return true
}

/**
 * 宿主「展开右侧栏」按钮当前是否可见——若可见，说明右侧栏处于收起态，
 * 即使 DOM 里还残留着 `data-sidebar-right-panel="fullscreen"` 的隐藏副本也不是全屏。
 */
function isRightPanelCollapsedInDom(doc: Document): boolean {
  for (const button of doc.querySelectorAll('[data-sidebar-right-expand]')) {
    const rect = button.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      continue
    const style = doc.defaultView?.getComputedStyle(button)
    if (style === undefined || (style.display !== 'none' && style.visibility !== 'hidden'))
      return true
  }
  return false
}

/**
 * 收集属于当前会话的候选全屏面板（包含当前隐藏的元素）。
 *
 * 候选集合绑定到 DOM 存在与会话归属，而不是可见性：隐藏时继续留着观察者，
 * 同一面板仅通过 `style` / `class` / `hidden` 重新显示时才能自动恢复全屏标记，
 * 且不会在 `ResizeObserver` 首次通知时反复拆装观察者。
 */
function fullscreenCandidates(doc: Document, ownerSessionId?: string): Element[] {
  const candidates: Element[] = []
  for (const panel of doc.querySelectorAll(FULLSCREEN_SELECTOR)) {
    const sessionId = panel.getAttribute(HOST_SESSION_ATTR)
    if (ownerSessionId !== undefined && sessionId && sessionId !== ownerSessionId)
      continue
    candidates.push(panel)
  }
  return candidates
}

/** 活跃观察者的外部同步回调：会话切换调用 `syncRightPanelFullscreen` 时顺带对齐监听集合。 */
const externalSyncHooks = new Set<(ownerSessionId?: string) => void>()

/**
 * 读一次宿主面板的全屏态并同步到 `<body>`。`<body>` 缺席（SSR、极端环境）
 * 时什么都不做。
 * @returns 当前是否全屏。
 */
export function syncRightPanelFullscreen(ownerSessionId?: string): boolean {
  const body = typeof document === 'undefined'
    ? null
    : document.body
  if (body === null)
    return false
  const fullscreen = !isRightPanelCollapsedInDom(document)
    && fullscreenCandidates(document, ownerSessionId).some(isElementVisible)
  // 只有答案**变了**才动 DOM：这个标签每写一次都是一次 body 属性变更，而 body
  // 的属性变更会让 `.bottomPanel` 那一族后代失效 —— 正是本模块要省掉的开销。
  if (fullscreen !== body.hasAttribute(FULLSCREEN_BODY_ATTR)) {
    if (fullscreen)
      body.setAttribute(FULLSCREEN_BODY_ATTR, '')
    else body.removeAttribute(FULLSCREEN_BODY_ATTR)
  }
  for (const hook of externalSyncHooks)
    hook(ownerSessionId)
  return fullscreen
}

/**
 * 开始把宿主的全屏态镜像到 `<body>`：立刻读一次，此后只在该属性变化、
 * 宿主右侧栏开合或候选全屏面板显隐/卸载时重读（稳态零流式监听开销）。
 * @returns 拆掉观察者并抹掉自己写的标签（侧栏卸载 / 插件停用时调用）。
 */
export function installRightPanelFullscreenFlag(getOwnerSessionId?: () => string | undefined): () => void {
  const doc = typeof document === 'undefined'
    ? undefined
    : document
  if (doc === undefined)
    return () => {}

  const watchedPanels = new Set<Element>()
  const watchedParents = new Set<Element>()
  let panelWatcher: MutationObserver | undefined
  let clickFrame: number | undefined
  let reconciling = false

  // 单个 ResizeObserver 贯穿整个生命周期：只对新增面板 observe、移除面板 unobserve，
  // 避免在回调里反复新建/重绑导致初始尺寸通知无限循环。
  const panelResize = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { sync() })
    : undefined

  const clearPanelWatchers = (): void => {
    panelWatcher?.disconnect()
    panelWatcher = undefined
    panelResize?.disconnect()
    watchedPanels.clear()
    watchedParents.clear()
  }

  const clear = (): void => {
    clearPanelWatchers()
    if (clickFrame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(clickFrame)
      clickFrame = undefined
    }
    doc.body?.removeAttribute(FULLSCREEN_BODY_ATTR)
  }

  const reconcileCandidates = (ownerSessionId?: string): void => {
    if (typeof MutationObserver === 'undefined' && panelResize === undefined)
      return
    const nextPanels = new Set(fullscreenCandidates(doc, ownerSessionId))
    const nextParents = new Set<Element>()
    for (const panel of nextPanels) {
      if (panel.parentElement !== null)
        nextParents.add(panel.parentElement)
    }

    let panelsChanged = nextPanels.size !== watchedPanels.size
    if (!panelsChanged) {
      for (const panel of nextPanels) {
        if (!watchedPanels.has(panel)) {
          panelsChanged = true
          break
        }
      }
    }
    let parentsChanged = nextParents.size !== watchedParents.size
    if (!parentsChanged) {
      for (const parent of nextParents) {
        if (!watchedParents.has(parent)) {
          parentsChanged = true
          break
        }
      }
    }
    if (!panelsChanged && !parentsChanged)
      return

    if (panelResize !== undefined) {
      for (const panel of watchedPanels) {
        if (!nextPanels.has(panel))
          panelResize.unobserve(panel)
      }
      for (const panel of nextPanels) {
        if (!watchedPanels.has(panel))
          panelResize.observe(panel)
      }
    }

    watchedPanels.clear()
    for (const panel of nextPanels)
      watchedPanels.add(panel)
    watchedParents.clear()
    for (const parent of nextParents)
      watchedParents.add(parent)

    panelWatcher?.disconnect()
    panelWatcher = undefined
    if (typeof MutationObserver === 'undefined' || watchedPanels.size === 0)
      return

    panelWatcher = new MutationObserver(() => { sync() })
    for (const panel of watchedPanels) {
      panelWatcher.observe(panel, {
        attributes: true,
        attributeFilter: [
          'style',
          'class',
          'hidden',
          'aria-hidden',
        ],
      })
    }
    for (const parent of watchedParents) {
      panelWatcher.observe(parent, { childList: true })
    }
  }

  const onExternalSync = (ownerSessionId?: string): void => {
    if (reconciling)
      return
    reconciling = true
    try {
      reconcileCandidates(ownerSessionId ?? getOwnerSessionId?.())
    }
    finally {
      reconciling = false
    }
  }

  function sync(): void {
    const ownerSessionId = getOwnerSessionId?.()
    reconciling = true
    try {
      syncRightPanelFullscreen(ownerSessionId)
      reconcileCandidates(ownerSessionId)
    }
    finally {
      reconciling = false
    }
  }

  externalSyncHooks.add(onExternalSync)
  sync()

  // 没有 MutationObserver 的环境（老引擎、部分测试运行时）退化成「装一次」：
  // 标签仍是权威值，只是不会跟着宿主翻。
  if (typeof MutationObserver === 'undefined') {
    return () => {
      externalSyncHooks.delete(onExternalSync)
      clear()
    }
  }

  const watcher = new MutationObserver(() => { sync() })
  watcher.observe(doc.documentElement, {
    attributes: true,
    subtree: true,
    attributeFilter: [HOST_PANEL_ATTR, HOST_SESSION_ATTR],
  })

  const onDocumentClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element
      ? event.target
      : null
    if (target?.closest('[data-sidebar-right-expand], [data-sidebar-right-toggle]') === null)
      return
    if (typeof requestAnimationFrame === 'function') {
      if (clickFrame !== undefined)
        cancelAnimationFrame(clickFrame)
      clickFrame = requestAnimationFrame(() => {
        clickFrame = undefined
        sync()
      })
    }
    else {
      sync()
    }
  }
  const view = doc.defaultView
  doc.addEventListener('click', onDocumentClick, true)
  view?.addEventListener('resize', sync)

  return () => {
    externalSyncHooks.delete(onExternalSync)
    watcher.disconnect()
    doc.removeEventListener('click', onDocumentClick, true)
    view?.removeEventListener('resize', sync)
    clear()
  }
}
