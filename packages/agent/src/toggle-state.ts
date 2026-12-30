// Whether a checkbox, radio or switch is on, read from the element its ref names. A page that draws its own toggle hides
// the real input, and the ref is then the row drawn for it (perception's `lendHiddenToggles`): a <label>, a box in one,
// or a plain row. None of those says `checked`, so the input is found from them.

export interface ToggleState {
  /** null: neither an input nor an aria-checked was found, so the page does not say. */
  on: boolean | null;
  /** A radio: a click is not expected to turn it off. */
  radio: boolean;
}

/**
 * Runs in the page, on the ref's element: the input itself, else the element's own aria-checked (an input inside it may
 * not be kept in step), else its label's control or the one native toggle inside it (open shadow roots too). A box drawn
 * inside a label is read through that label, unless the label is around several toggles.
 */
export const TOGGLE_STATE = `function(){
  const el = this.nodeType === 1 ? this : this.parentElement;
  const native = (e) => !!e && e.localName === 'input' && (e.type === 'checkbox' || e.type === 'radio');
  const inside = (root, found) => {
    for (const e of root.querySelectorAll('*')) {
      if (native(e)) found.push(e);
      if (e.shadowRoot) inside(e.shadowRoot, found);
      if (found.length > 1) break;
    }
    return found;
  };
  const only = (root) => {
    const found = inside(root, []);
    if (root.shadowRoot) inside(root.shadowRoot, found);
    return found.length === 1 ? found[0] : null;
  };
  if (!el) return { on: null, radio: false };
  if (native(el)) return { on: el.checked, radio: el.type === 'radio' };
  const aria = el.getAttribute('aria-checked');
  if (aria === 'true' || aria === 'false') return { on: aria === 'true', radio: el.getAttribute('role') === 'radio' };
  const around = el.localName !== 'label' ? el.closest('label') : null;
  const box = el.localName === 'label' && native(el.control) ? el.control
    : only(el) || (around && native(around.control) && inside(around, []).length < 2 ? around.control : around && only(around));
  return box ? { on: box.checked, radio: box.type === 'radio' } : { on: null, radio: false };
}`;
