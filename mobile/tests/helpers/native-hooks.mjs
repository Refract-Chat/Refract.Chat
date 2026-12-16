/** Minimal hook lifecycle for the native-module component mocks used by Node regression tests. */
export function createHookRenderer(render) {
  const slots = [];
  let cursor = 0;
  let dirty = true;
  let disposed = false;
  let current;
  let pending = [];
  const equal = (left, right) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((value, i) => Object.is(value, right[i]));
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } });

  const react = {
    __esModule: true,
    default: { createElement },
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) {
        const slot = { value: typeof initial === "function" ? initial() : initial };
        slot.set = (update) => {
          if (disposed) return;
          const next = typeof update === "function" ? update(slot.value) : update;
          if (!Object.is(next, slot.value)) {
            slot.value = next;
            dirty = true;
          }
        };
        slots[index] = slot;
      }
      return [slots[index].value, slots[index].set];
    },
    useRef(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { value: callback, deps };
      return slots[index].value;
    },
    useMemo(calculate, deps) {
      const index = cursor++;
      if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { value: calculate(), deps };
      return slots[index].value;
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !equal(previous.deps, deps)) {
        const slot = { deps, cleanup: previous?.cleanup };
        slots[index] = slot;
        pending.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      }
    },
  };

  return {
    react,
    get tree() {
      return current;
    },
    flush() {
      if (disposed) throw new Error("Cannot render an unmounted component");
      dirty = true;
      let passes = 0;
      while (dirty) {
        if (++passes > 100) throw new Error("Hook rendering did not settle");
        dirty = false;
        cursor = 0;
        pending = [];
        current = render();
        for (const effect of pending) effect();
      }
      return current;
    },
    unmount() {
      disposed = true;
      for (const slot of slots) slot.cleanup?.();
    },
  };
}
