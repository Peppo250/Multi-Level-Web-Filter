# Explicit-text classifier

Used by Level 2 (is this page mostly explicit?) and Level 3 (blur this explicit paragraph). It runs inside the
extension: `extension/data/text_model.json` is a plain `{feature: weight}` logistic-regression model scored by
`extension/lib/textmodel.js`. No server is needed.

## Rebuild

```bash
pip install -r requirements.txt
python ml/build_corpus.py <raw_dir>   # writes build/corpus/corpus.jsonl
python ml/train_text_model.py         # writes extension/data/text_model.json, ml/text_model_report.json,
                                      # tests/fixtures/texts.json and tests/fixtures/parity.json
```

`<raw_dir>` must contain:

| file | source | role |
|---|---|---|
| `lit_prefix.json` | first ~8 MB of `jukofyork/literotica-fiction-paragraphs` (Hugging Face, shuffled → random sample) | explicit positives + plain narrative negatives |
| `ero_ood.parquet` | `xyntraistudios/erotic-stories-nsfw` | explicit positives from an unseen source (test only) |
| `wp.parquet` | `ganjaninja/writing-prompts-sfw-nsfw-interleaved` | general fiction (3,000 train negatives, 1,500 held-out test) |
| `agnews_test.parquet` | `fancyzhx/ag_news` test split | news negatives |
| `imdb_test.parquet` | `stanfordnlp/imdb` test split | film-review negatives (discuss sex scenes, use profanity) |

Wikipedia text is fetched live and cached in `build/corpus/wiki_cache.jsonl`: random article intros, plus about 100
**hard-negative articles** (sexual health, anatomy, sexuality, crime reporting, the adult industry, art). These
are split *by article*, so the test articles are never seen in training. A content filter must not hide these.

## How the labels are made

* **explicit (1)**: a paragraph from an erotic-story source that contains at least one very explicit term and
  a second sexual term (`gold_explicit()` in `build_corpus.py`).
* **safe (0)**: news, reviews, encyclopedia text, general fiction, and erotic-story paragraphs with no sexual
  vocabulary at all.

Paragraphs that are neither clearly explicit nor clearly plain are left out. A few "plain" story paragraphs are
still sexual without using any listed word, so some reported "false positives" in that bucket are label noise.

## Threshold

The trainer picks the lowest threshold that keeps **precision = 1.0 on the validation split** (precision
first), then reports the test splits. The current threshold is in `text_model.json`. Full numbers are in
`text_model_report.json`.
