"""Builds the labelled text corpus for the explicit-text classifier.

Usage:
    python ml/build_corpus.py <raw_dir>

<raw_dir> must contain (download links in ml/README.md):
    lit_prefix.json      first ~8 MB of jukofyork/literotica-fiction-paragraphs (shuffled -> random sample)
    wp.parquet           ganjaninja/writing-prompts-sfw-nsfw-interleaved (out-of-domain non-explicit fiction, test only)
    ero_ood.parquet      xyntraistudios/erotic-stories-nsfw (out-of-domain explicit stories, test only)
    agnews_test.parquet  fancyzhx/ag_news test split
    imdb_test.parquet    stanfordnlp/imdb test split
Wikipedia text is fetched live (random article intros + a fixed set of "hard negative" articles on sexual
health, sexuality, crime reporting, art and culture, which a filter must NOT hide).

Writes build/corpus/corpus.jsonl with fields: text, label (1 explicit / 0 safe), source, group, split.
"""
import json
import random
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build" / "corpus"
UA = "MultiLevelWebFilterCorpus/1.0 (low-volume text-classifier corpus builder)"
random.seed(13)

# Gold labelling of explicit paragraphs: high-precision sexual-act / genital terms.
VERY_STRONG = re.compile(
    r"\b(cock|cocks|pussy|pussies|clit|blowjob|blow job|handjob|hand job|cumming|cumshot|dildo|creampie|"
    r"deepthroat\w*|fellatio|cunnilingus|titfuck\w*|fucked (?:her|him|me)|fucking (?:her|him|me)|"
    r"jerked? (?:him|me) off|her slit|his shaft|throbbing (?:member|shaft|cock))\b", re.I)
STRONG = re.compile(
    r"\b(orgasm\w*|erection|nipples?|moan(?:ed|ing|s)?|thrust(?:ed|ing|s)?|cum|horny|aroused|"
    r"naked|breasts?|tits?|panties|ass|penis|vagina|labia|ejaculat\w*|climax(?:ed)?|"
    r"lick(?:ed|ing)? (?:her|his)|suck(?:ed|ing)? (?:her|his)|inside (?:her|me)|spread (?:her|my) legs)\b", re.I)
SUGGESTIVE = re.compile(r"\b(kiss\w*|bed|sex\w*|lust|desire|body|touch\w*|naked|breast\w*|lips|thigh\w*)\b", re.I)
# Used only to keep "plain" negatives clean: any of these makes a paragraph too ambiguous to label safe.
PLAINLY_SEXUAL = re.compile(r"\b(fuck\w*|lick\w*|suck\w*|mouth|swallow\w*|moan\w*|gasp\w*|groan\w*|undress\w*|robe|panty|"
                            r"panties|bra|tease|teasing|wet|hard|stroke\w*|rub\w*|tongue|nipple\w*|shower|naked|nude|"
                            r"aroused|horny|throb\w*|cum\w*|pleasure|climax\w*|orgasm\w*|inside)\b", re.I)


def gold_explicit(t: str) -> bool:
    vs = len(set(m.lower() for m in VERY_STRONG.findall(t)))
    s = len(set(m.lower() for m in STRONG.findall(t)))
    return vs >= 1 and (vs + s) >= 2 or s >= 4


def clean(t: str) -> str:
    return re.sub(r"\s+", " ", str(t)).strip()


def wiki(params):
    q = urllib.parse.urlencode({**params, "format": "json", "formatversion": 2})
    req = urllib.request.Request("https://en.wikipedia.org/w/api.php?" + q, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            time.sleep(0.3)  # stay well under Wikimedia API rate limits
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            print("  wiki retry", attempt, e)
            time.sleep(2 + attempt * 3)
    return {}


def paragraphs(text: str, lo=80, hi=1500):
    for p in re.split(r"\n+", text):
        p = clean(p)
        if p.startswith("==") or not (lo <= len(p) <= hi):
            continue
        yield p


def chunks(text: str, target=450):
    """Paragraphs if the text has them, otherwise sentence-packed chunks of ~target chars."""
    paras = list(paragraphs(text))
    if paras:
        return paras
    out, cur = [], ""
    for s in re.split(r"(?<=[.!?\"])\s+", clean(text)):
        cur = (cur + " " + s).strip()
        if len(cur) >= target:
            out.append(cur)
            cur = ""
    if len(cur) >= 80:
        out.append(cur)
    return out


HARD_NEGATIVE_ARTICLES = [
    # sexual health / anatomy / medicine
    "Sexual intercourse", "Human sexual activity", "Sex education", "Masturbation", "Orgasm", "Penis", "Vagina",
    "Clitoris", "Erection", "Condom", "Sexually transmitted infection", "HIV/AIDS", "Breast cancer",
    "Prostate cancer", "Puberty", "Menstruation", "Pregnancy", "Erectile dysfunction", "Sildenafil",
    "Contraception", "Combined oral contraceptive pill", "Circumcision", "Female genital mutilation", "Breastfeeding",
    "Testicle", "Sperm", "Ovulation", "Human reproductive system", "Sexual dysfunction", "Vulva", "Anal sex",
    "Oral sex", "Sex toy", "Dildo", "Kegel exercise", "Pornography addiction",
    # sexuality / identity / society
    "Human sexuality", "Sexual orientation", "Homosexuality", "Transgender", "Asexuality", "Polyamory",
    "Kinsey Reports", "Masters and Johnson", "BDSM", "Sexual fetishism", "Nudity", "Naturism", "Kama Sutra",
    # crime / news / law
    "Rape", "Sexual harassment", "Child sexual abuse", "Prostitution", "Sex trafficking", "Me Too movement",
    "Harvey Weinstein", "Jeffrey Epstein", "Stormy Daniels", "Obscenity", "Miller v. California", "Larry Flynt",
    "Sex scandal", "Revenge porn", "Brothel", "Strip club",
    # industry / media / culture (encyclopedic coverage of adult topics)
    "Pornography", "Pornhub", "OnlyFans", "Playboy", "Hugh Hefner", "Hustler (magazine)", "Erotic literature",
    "Fifty Shades of Grey", "Lady Chatterley's Lover", "Romance novel", "Burlesque", "Venus of Willendorf",
    "The Birth of Venus", "David (Michelangelo)", "Game of Thrones", "Euphoria (American TV series)", "Bridgerton",
    "Pin-up model", "Boudoir photography", "Erotic art",
]


def main(raw: Path):
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []

    # --- literotica paragraphs (train/test, in-domain explicit + non-explicit narrative) ---
    raw_lit = (raw / "lit_prefix.json").read_text(encoding="utf8", errors="ignore")
    lit = []
    for m in re.finditer(r'"text":\s*("(?:[^"\\]|\\.)*")', raw_lit):
        try:
            lit.append(clean(json.loads(m.group(1))))
        except json.JSONDecodeError:
            pass
    pos = [t for t in lit if len(t) >= 80 and gold_explicit(t)]
    nonexp = [t for t in lit if len(t) >= 80 and not STRONG.search(t) and not VERY_STRONG.search(t)
              and not SUGGESTIVE.search(t) and not PLAINLY_SEXUAL.search(t)]
    random.shuffle(pos); random.shuffle(nonexp)
    print(f"literotica: {len(lit)} paragraphs, {len(pos)} gold explicit, {len(nonexp)} plainly non-sexual narrative")
    rows += [dict(text=t, label=1, source="literotica", group="lit") for t in pos[:6000]]
    rows += [dict(text=t, label=0, source="literotica_plain", group="litplain") for t in nonexp[:2000]]

    # --- out-of-domain test set (sources never used for training) ---
    # explicit: xyntraistudios/erotic-stories-nsfw stories; non-explicit: writing-prompts fiction
    ero = pd.read_parquet(raw / "ero_ood.parquet")
    ood_pos = []
    for conv in ero.conversations:
        for msg in conv:
            if msg.get("role") == "system":
                continue
            for p in chunks(msg.get("content", "")):
                if gold_explicit(p):
                    ood_pos.append(p)
    wp = pd.read_parquet(raw / "wp.parquet")
    wp_neg = []
    for conv in wp.conversations:
        for msg in conv:
            if msg["from"] != "gpt":
                continue
            for p in paragraphs(msg["value"]):
                if not STRONG.search(p) and not VERY_STRONG.search(p) and not PLAINLY_SEXUAL.search(p):
                    wp_neg.append(p)
    ood_pos = list(dict.fromkeys(ood_pos))
    random.shuffle(ood_pos); random.shuffle(wp_neg)
    print(f"out-of-domain: {len(ood_pos)} explicit story paragraphs, {len(wp_neg)} non-explicit fiction paragraphs")
    rows += [dict(text=t, label=1, source="ood_erotic_stories", group="ood", split="ood") for t in ood_pos[:1500]]
    rows += [dict(text=t, label=0, source="fiction_heldout", group="ood", split="ood") for t in wp_neg[:1500]]
    # different paragraphs of general fiction as TRAINING negatives, so narrative intimacy/violence is not "explicit"
    rows += [dict(text=t, label=0, source="fiction_train", group="fiction", split="train") for t in wp_neg[1500:4500]]

    # --- news + reviews (safe; IMDB reviews regularly discuss sex scenes and use profanity) ---
    ag = pd.read_parquet(raw / "agnews_test.parquet")
    rows += [dict(text=clean(t), label=0, source="agnews", group="news") for t in ag.text.sample(4000, random_state=1)]
    im = pd.read_parquet(raw / "imdb_test.parquet")
    for t in im.text.sample(3000, random_state=1):
        t = clean(re.sub(r"<br\s*/?>", " ", t))
        rows.append(dict(text=t[:1500], label=0, source="imdb", group="reviews"))

    # --- Wikipedia (cached: the API rate-limits aggressively) ---
    cache = OUT / "wiki_cache.jsonl"
    if not cache.exists() and (OUT / "corpus.jsonl").exists():  # seed the cache from a previous corpus
        prev = [json.loads(l) for l in (OUT / "corpus.jsonl").read_text(encoding="utf8").splitlines()]
        wrows = [r for r in prev if r["source"].startswith("wikipedia")]
        if wrows:
            cache.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in wrows), encoding="utf8")
    if cache.exists():
        wrows = [json.loads(l) for l in cache.read_text(encoding="utf8").splitlines() if l.strip()]
        for r in wrows:
            if r["source"] == "wikipedia_random":
                r["split"] = None
        rows += wrows
        print(f"wikipedia: reused {len(wrows)} cached rows")
    else:
        rows += fetch_wikipedia()
    finish(rows)


def fetch_wikipedia():
    rows = []
    seen = set()
    for i in range(120):
        j = wiki(dict(action="query", generator="random", grnnamespace=0, grnlimit=20, prop="extracts",
                      exintro=1, explaintext=1, exlimit=20))
        for p in (j.get("query") or {}).get("pages", []):
            ex = clean(p.get("extract", ""))
            if len(ex) >= 80 and p["title"] not in seen:
                seen.add(p["title"])
                rows.append(dict(text=ex[:1500], label=0, source="wikipedia_random", group="wiki"))
        if i % 20 == 0:
            print("wiki random batch", i, len(seen))

    # --- Wikipedia hard negatives: split by ARTICLE so test articles are unseen ---
    arts = HARD_NEGATIVE_ARTICLES[:]
    random.shuffle(arts)
    test_arts = set(arts[: len(arts) // 3])
    for title in HARD_NEGATIVE_ARTICLES:
        j = wiki(dict(action="query", prop="extracts", explaintext=1, titles=title, redirects=1))
        pages = (j.get("query") or {}).get("pages", [])
        text = pages[0].get("extract", "") if pages else ""
        n = 0
        for p in paragraphs(text):
            rows.append(dict(text=p, label=0, source="wikipedia_hard", group="hard:" + title,
                             split="test" if title in test_arts else "train"))
            n += 1
        print(f"hard negative {title!r}: {n} paragraphs{' (TEST)' if title in test_arts else ''}")
    (OUT / "wiki_cache.jsonl").write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf8")
    return rows


def finish(rows):
    # --- assign splits for the rest (80/20) ---
    for r in rows:
        if r.get("split") is None:
            r["split"] = "test" if random.random() < 0.2 else "train"
    with open(OUT / "corpus.jsonl", "w", encoding="utf8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    df = pd.DataFrame(rows)
    print(df.groupby(["source", "split", "label"]).size())


if __name__ == "__main__":
    main(Path(sys.argv[1]))
