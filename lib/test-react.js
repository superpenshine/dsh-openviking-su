/**
 * A tiny stand-in for React, enough to render the browser components in a test.
 *
 * It models what the plugin's components use: element creation, the two state
 * hooks, and finding / clicking an element in the rendered output. Effects run
 * after each render, as React runs them after commit.
 */

/** Create an element description. */
export function createElement(type, props, ...children) {
  return { type, props: { ...(props ?? {}), children: children.flat(Infinity) }, key: props?.key };
}

/** Render an element tree to a plain node tree that tests can search. */
export function render(element) {
  if (element === null || element === undefined || element === false) return null;
  if (typeof element === "string" || typeof element === "number") return { text: String(element) };
  if (Array.isArray(element)) return element.map(render);
  const { type, props } = element;
  if (typeof type === "function") return render(type(props));
  const children = (props.children ?? []).map(render);
  return { type, props: { ...props, children: undefined }, children };
}

/** Text content of a rendered node. */
export function textOf(node) {
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node.text !== undefined) return node.text;
  return (node.children ?? []).map(textOf).join("");
}

/** The first node in the tree whose class list contains `className`. */
export function findByClass(node, className) {
  if (node === null || node === undefined || Array.isArray(node) === false && node.text !== undefined) return null;
  const nodes = Array.isArray(node) ? node : [node];
  for (const candidate of nodes) {
    if (candidate === null) continue;
    const classes = String(candidate.props?.className ?? "").split(/\s+/);
    if (classes.includes(className)) return candidate;
    const nested = findByClass(candidate.children ?? [], className);
    if (nested) return nested;
  }
  return null;
}

/**
 * A renderer that keeps hook state between renders, the way a mounted
 * component does.
 */
export function createRenderer() {
  const hooks = [];
  let cursor = 0;
  let effects = [];
  /** The mounted component and its latest props. */
  let mounted;
  /** The latest rendered tree. */
  let tree;
  /** Whether a state update asked for another render while rendering. */
  let dirty = false;
  let rendering = false;
  /** How many hooks the previous render called, once it has rendered once. */
  let hookCount;

  /** Render once and run the effects it scheduled. */
  function renderOnce() {
    if (rendering) { dirty = true; return tree; }
    rendering = true;
    try {
      // A state update made from an effect schedules another pass, as React's
      // render loop does; the loop ends when a pass changes no state.
      do {
        dirty = false;
        cursor = 0;
        effects = [];
        tree = render(mounted.component(mounted.props));
        // A component must call the same hooks on every render. React refuses
        // one that calls more or fewer after an early return came and went —
        // "Rendered more hooks than during the previous render" — and unmounts
        // it. The stand-in used to let that pass, so a hook placed below an
        // early return tested green and took the component off a real page.
        if (hookCount !== undefined && cursor !== hookCount) {
          throw new Error(`Rendered ${cursor > hookCount ? "more" : "fewer"} hooks than during the previous render (${hookCount} then, ${cursor} now)`);
        }
        hookCount = cursor;
        for (const effect of effects) effect();
      } while (dirty);
    } finally {
      rendering = false;
    }
    return tree;
  }

  /** The hook implementations handed to a component as `React`. */
  const React = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
      return [hooks[index], (next) => {
        const value = typeof next === "function" ? next(hooks[index]) : next;
        // React bails out of a re-render when the state is unchanged; so does this.
        if (Object.is(value, hooks[index])) return;
        hooks[index] = value;
        if (rendering) dirty = true;
        else renderOnce();
      }];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = hooks[index];
      const changed = previous === undefined || deps === undefined || deps.some((value, at) => value !== previous.deps[at]);
      hooks[index] = { deps };
      if (changed) effects.push(effect);
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const previous = hooks[index];
      const changed = previous === undefined || deps === undefined || deps.some((value, at) => value !== previous.deps[at]);
      if (changed) hooks[index] = { deps, value: factory() };
      return hooks[index].value;
    },
    // useCallback is useMemo for a function
    useCallback: (fn, deps) => React.useMemo(() => fn, deps),
    useRef(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    /**
     * Read an external store, as React 18+ does: the render answers
     * `getSnapshot()` as it is right now, and the component subscribes in an
     * effect, re-rendering on each notification. A changed function identity
     * resubscribes, which is what React's own dependency comparison does.
     */
    useSyncExternalStore(subscribe, getSnapshot) {
      // an effect keyed on both functions: it re-runs, and so resubscribes, when either changes
      React.useEffect(() => subscribe(() => renderOnce()), [subscribe, getSnapshot]);
      return getSnapshot();
    },
  };

  return {
    React,
    /** Mount a component and render it. */
    mount(component, props) { mounted = { component, props }; return renderOnce(); },
    /** Re-render the mounted component with new props. */
    update(props) { mounted.props = props; return renderOnce(); },
    /** The latest rendered tree, including every re-render a state update caused. */
    tree() { return tree; },
  };
}
