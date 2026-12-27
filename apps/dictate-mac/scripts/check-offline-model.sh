#!/usr/bin/env bash
# Downloads the offline speech model exactly as Dictate → Models does, writes up spoken clips with
# it (and with Apple's speech where this Mac allows it), and fails if the model's word error rate is
# over the limit (docs/PLAN-offline-speech-model.md R11). Runs on the Mac runner: .github/workflows/
# offline-speech-model.yml. Usage: scripts/check-offline-model.sh <built HotsauceDictate binary>
set -euo pipefail
BIN="$1"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
LIMIT="${WER_LIMIT:-0.12}"

# Runs a command for at most $1 seconds; a hung run is killed and counts as no answer.
within() {
  local seconds="$1"; shift
  "$@" & local pid=$!
  local waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( waited >= seconds )); then
      echo "  gave up after ${seconds}s: $*" >&2
      kill -9 "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 1; waited=$((waited + 1))
  done
  wait "$pid"
}

MODEL="$("$BIN" --download-speech-model "$WORK/models")"
echo "Model at $MODEL"

# Spoken by macOS's own voice: the same clips every run.
SENTENCES=(
  "Let's move the design review to Thursday afternoon and invite the whole team."
  "The quarterly report shows revenue grew twelve percent while costs stayed flat."
  "Please send the contract to legal before the end of the week."
  "I think we should ship the smaller version first and learn from real users."
  "Remind me to call the bank tomorrow morning about the wire transfer."
  "The new office has three meeting rooms, a kitchen and a quiet corner for calls."
)
: > "$WORK/results.tsv"
for i in "${!SENTENCES[@]}"; do
  clip="$WORK/clip$i.wav"
  say -o "$clip" --file-format=WAVE --data-format=LEI16@16000 "${SENTENCES[$i]}"
  for engine in model apple; do
    out="$WORK/$engine$i.json"
    # Each probe loads the model afresh (cold); Apple's speech may sit waiting for a permission
    # nobody can grant on a runner.
    limit=$([[ $engine == model ]] && echo 600 || echo 60)
    echo "clip $i, $engine"
    within "$limit" "$BIN" --on-device-file "$clip" --out "$out" --engine "$engine" --model-dir "$MODEL" || true
    [[ -f $out ]] && cat "$out" && echo
    printf '%s\t%s\t%s\n' "$engine" "${SENTENCES[$i]}" "$out" >> "$WORK/results.tsv"
  done
done

python3 - "$WORK/results.tsv" "$LIMIT" <<'PY'
import json, re, sys
def words(t): return re.sub(r"[^\w' ]", " ", t.lower()).split()
def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            prev, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
    return d[len(h)], len(r)
totals, notes = {}, {}
for line in open(sys.argv[1]):
    engine, ref, path = line.rstrip("\n").split("\t")
    try:
        out = json.load(open(path))
    except Exception:
        out = {"error": "no answer"}
    if "text" not in out:
        notes.setdefault(engine, out.get("error", "?"))
        continue
    errors, n = wer(ref, out["text"])
    t = totals.setdefault(engine, [0, 0, 0])
    t[0] += errors; t[1] += n; t[2] += out.get("ms", 0)
    print(f"{engine:5} {errors}/{n} {out.get('ms', 0):>5} ms  {out['text']}")
for engine in ("model", "apple"):
    if engine in totals:
        e, n, ms = totals[engine]
        print(f"{engine}: WER {e / n:.1%}, {ms} ms in all")
    else:
        print(f"{engine}: not run ({notes.get(engine, '?')})")
if "model" not in totals:
    sys.exit("The model wrote nothing up")
e, n, _ = totals["model"]
if e / n > float(sys.argv[2]):
    sys.exit(f"The model's word error rate {e / n:.1%} is over {float(sys.argv[2]):.0%}")
PY
