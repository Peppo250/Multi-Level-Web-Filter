"""Trains the explicit-text classifier used by Level 2 (page) and Level 3 (element) filtering.

    python ml/train_text_model.py            (needs build/corpus/corpus.jsonl from ml/build_corpus.py)

Model: logistic regression over binary word unigrams + bigrams, L2-normalised by the number of known
features in the text. It is exported as a plain {feature: weight} JSON so the extension can score text in
JavaScript with no server. Evaluation below uses `score()`, a line-for-line port of extension/lib/textmodel.js,
so the reported numbers are those of the shipped model, not of sklearn's internals.
"""
import json
import math
import re
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_recall_fscore_support

ROOT = Path(__file__).resolve().parent.parent
CORPUS = ROOT / "build" / "corpus" / "corpus.jsonl"
OUT = ROOT / "extension" / "data" / "text_model.json"
REPORT = ROOT / "ml" / "text_model_report.json"
MAX_FEATURES = 30000
TARGET_PRECISION = 1.0  # no false positives allowed on validation: precision first


def tokens(text: str):
    t = text.lower().replace("’", "'").replace("'", "")
    return re.findall(r"[a-z0-9]+", t)


def features(text: str):
    tk = tokens(text)
    f = set(tk)
    f.update(a + " " + b for a, b in zip(tk, tk[1:]))
    return f


def score(model, text: str) -> float:
    """Exact port of the JS scorer (extension/lib/textmodel.js)."""
    w = model["weights"]
    hits = [w[f] for f in features(text) if f in w]
    if not hits:
        z = model["bias"]
    else:
        z = model["bias"] + sum(hits) / math.sqrt(len(hits))
    return 1.0 / (1.0 + math.exp(-z))


def prf(y, p):
    pr, rc, f1, _ = precision_recall_fscore_support(y, p, average="binary", zero_division=0)
    tp = int(sum(1 for a, b in zip(y, p) if a and b))
    fp = int(sum(1 for a, b in zip(y, p) if not a and b))
    fn = int(sum(1 for a, b in zip(y, p) if a and not b))
    tn = int(sum(1 for a, b in zip(y, p) if not a and not b))
    return dict(precision=round(pr, 4), recall=round(rc, 4), f1=round(f1, 4), tp=tp, fp=fp, fn=fn, tn=tn, n=len(y))


def main():
    rows = [json.loads(l) for l in CORPUS.read_text(encoding="utf8").splitlines()]
    train = [r for r in rows if r["split"] == "train"]
    rng = np.random.default_rng(7)
    is_val = rng.random(len(train)) < 0.15
    fit = [r for r, v in zip(train, is_val) if not v]
    val = [r for r, v in zip(train, is_val) if v]

    df = Counter()
    for r in fit:
        df.update(features(r["text"]))
    vocab = [f for f, c in df.most_common() if c >= 3][:MAX_FEATURES]
    index = {f: i for i, f in enumerate(vocab)}

    def matrix(rs):
        data, ind, ptr = [], [], [0]
        for r in rs:
            idx = sorted(index[f] for f in features(r["text"]) if f in index)
            v = 1.0 / math.sqrt(len(idx)) if idx else 0.0
            ind += idx; data += [v] * len(idx); ptr.append(len(ind))
        return csr_matrix((data, ind, ptr), shape=(len(rs), len(vocab)))

    Xf, yf = matrix(fit), np.array([r["label"] for r in fit])
    best = None
    for C in (1, 3, 10, 30):
        clf = LogisticRegression(C=C, max_iter=3000, class_weight="balanced")
        clf.fit(Xf, yf)
        model = {"bias": float(clf.intercept_[0]),
                 "weights": {f: round(float(w), 4) for f, w in zip(vocab, clf.coef_[0]) if abs(w) >= 1e-3}}
        sv = [score(model, r["text"]) for r in val]
        yv = [r["label"] for r in val]
        # lowest threshold reaching the precision target on validation -> best recall at that precision
        thr = None
        for t in np.arange(0.5, 0.999, 0.01):
            m = prf(yv, [s >= t for s in sv])
            if m["precision"] >= TARGET_PRECISION:
                thr = round(float(t), 2)
                break
        thr = thr or 0.99
        m = prf(yv, [s >= thr for s in sv])
        print(f"C={C}: threshold={thr} val={m}")
        if best is None or m["f1"] > best[2]["f1"]:
            best = (C, model, m, thr)

    C, model, val_metrics, thr = best
    model["threshold"] = thr
    model["meta"] = {"C": C, "features": len(model["weights"]), "tokenizer": "lowercase, strip apostrophes, [a-z0-9]+, unigrams+bigrams"}

    report = {"chosen": {"C": C, "threshold": thr, "validation": val_metrics}, "test": {}}
    test = [r for r in rows if r["split"] == "test"]
    ood = [r for r in rows if r["split"] == "ood"]

    def evaluate(name, rs):
        y = [r["label"] for r in rs]
        p = [score(model, r["text"]) >= thr for r in rs]
        report["test"][name] = prf(y, p)
        return p

    p_test = evaluate("in_domain_test (literotica vs wiki/news/imdb/hard-negatives)", test)
    evaluate("out_of_domain (unseen explicit source vs held-out general fiction)", ood)
    by_source = {}
    for src in sorted(set(r["source"] for r in test + ood)):
        rs = [r for r in test + ood if r["source"] == src]
        y = [r["label"] for r in rs]
        p = [score(model, r["text"]) >= thr for r in rs]
        flagged = sum(p)
        by_source[src] = {"n": len(rs), "label": y[0], "flagged": flagged}
    report["by_source"] = by_source
    # Show the false positives on unseen hard-negative articles: these are the risky ones.
    report["false_positive_examples"] = [
        {"source": r["source"], "group": r["group"], "score": round(score(model, r["text"]), 3), "text": r["text"][:220]}
        for r, p in zip(test, p_test) if p and not r["label"]][:25]

    # Fixture texts for the browser suite + parity samples for the JS port: held-out data only, never training data.
    import base64
    import random as _r
    _r.seed(5)
    enc = lambda t: base64.b64encode(t.encode("utf8")).decode("ascii")  # noqa: E731
    def pick(src, n, label=None, split=("test", "ood")):
        rs = [r for r in rows if r["source"] == src and r["split"] in split and (label is None or r["label"] == label)
              and 80 <= len(r["text"]) <= 900]
        _r.shuffle(rs)
        return [r["text"] for r in rs[:n]]
    fixtures = {
        "explicit": (pick("ood_erotic_stories", 60, 1) + pick("literotica", 60, 1))[:60],
        "hard": pick("wikipedia_hard", 60), "news": pick("agnews", 25),
        "reviews": pick("imdb", 15), "wiki": pick("wikipedia_random", 12), "plain": pick("literotica_plain", 12),
    }
    FIX = ROOT / "tests" / "fixtures"
    FIX.mkdir(parents=True, exist_ok=True)
    (FIX / "texts.json").write_text(json.dumps({k: [enc(t) for t in v] for k, v in fixtures.items()}, indent=0), encoding="utf8")
    parity = [r["text"] for r in (test + ood)[::max(1, len(test + ood) // 300)]][:300]
    (FIX / "parity.json").write_text(json.dumps([{"t": enc(t), "s": score(model, t)} for t in parity]), encoding="utf8")

    OUT.write_text(json.dumps(model, separators=(",", ":")), encoding="utf8")
    REPORT.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8")
    print(json.dumps({k: v for k, v in report.items() if k != "false_positive_examples"}, indent=2))
    print("false positives on test:", len(report["false_positive_examples"]))
    for e in report["false_positive_examples"][:10]:
        print("  FP", e["score"], e["group"], "|", e["text"][:140])
    print(f"saved {OUT} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
