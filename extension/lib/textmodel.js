// Explicit-text classifier (logistic regression over word unigrams + bigrams).
// Must stay in sync with score() in ml/train_text_model.py — tests/unit.mjs checks parity.

export function tokens(text) {
  return text.toLowerCase().replace(/’/g, "'").replace(/'/g, "").match(/[a-z0-9]+/g) || [];
}

export function features(text) {
  const tk = tokens(text);
  const f = new Set(tk);
  for (let i = 0; i + 1 < tk.length; i++) f.add(tk[i] + " " + tk[i + 1]);
  return f;
}

export function loadModel(json) {
  return { bias: json.bias, threshold: json.threshold, weights: new Map(Object.entries(json.weights)) };
}

export function score(model, text) {
  let sum = 0, n = 0;
  for (const f of features(text)) {
    const v = model.weights.get(f);
    if (v !== undefined) { sum += v; n++; }
  }
  const z = n ? model.bias + sum / Math.sqrt(n) : model.bias;
  return 1 / (1 + Math.exp(-z));
}
