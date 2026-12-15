// Pure helpers for the optional "remember my resume" feature. No DOM and no global storage: the caller injects
// a storage object {getItem,setItem,removeItem}. Nothing is saved unless the visitor ticks the opt-in box.
export const RESUME_KEY = 'ajs.resume.v1';
export const REMEMBER_KEY = 'ajs.remember.v1';
export const RESUME_MAX = 20000;
export function loadResume(storage) {
  try {
    if (!storage || storage.getItem(REMEMBER_KEY) !== '1') return { text: '', remember: false };
    return { text: String(storage.getItem(RESUME_KEY) || ''), remember: true };
  } catch {
    return { text: '', remember: false };
  }
}
export function saveResume(storage, text, remember) {
  try {
    if (remember !== true) {
      storage.removeItem(RESUME_KEY);
      storage.removeItem(REMEMBER_KEY);
      return { saved: false };
    }
    const t = String(text || '');
    if (!t.trim() || t.length > RESUME_MAX) return { saved: false };
    storage.setItem(REMEMBER_KEY, '1');
    storage.setItem(RESUME_KEY, t);
    return { saved: true };
  } catch {
    return { saved: false };
  }
}
export function clearResume(storage) {
  try {
    storage.removeItem(RESUME_KEY);
    storage.removeItem(REMEMBER_KEY);
  } catch {
    // storage unavailable: nothing to clear
  }
}
const FIELDS = ['company', 'title', 'url', 'location', 'payText', 'fundingStage'];
// Fill only fields the visitor has not edited. touched: a Set or an object of field -> true.
export function mergeDetected(current, detected, touched) {
  const isTouched = (k) => (touched instanceof Set ? touched.has(k) : Boolean(touched && touched[k]));
  const out = {};
  for (const k of FIELDS) {
    const cur = String((current && current[k]) || '');
    const det = String((detected && detected[k]) || '');
    out[k] = isTouched(k) || !det ? cur : det;
  }
  return out;
}
