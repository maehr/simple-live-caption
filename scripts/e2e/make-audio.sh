#!/usr/bin/env bash
# Generate 16 kHz mono WAV test speech (en, de, fr) with macOS say.
# Output: scripts/e2e/audio/{en,de,fr}.wav (gitignored).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p audio

command -v ffmpeg >/dev/null || { echo "ffmpeg missing: brew install ffmpeg" >&2; exit 1; }

# pick <voice> [fallback]: first voice that say knows, else fail.
pick() {
  for v in "$@"; do
    if say -v '?' | grep -qF -- "$v "; then echo "$v"; return 0; fi
  done
  echo "no voice found among: $*" >&2; return 1
}

EN_VOICE=$(pick "Samantha" "Flo (English (US))")
DE_VOICE=$(pick "Anna" "Flo (German (Germany))")
FR_VOICE=$(pick "Thomas" "Amélie")

EN_TEXT="[[slnc 1000]] The morning meeting covered three topics. First, the budget for next quarter was approved without changes. Second, the release date moved by one week, so testing can finish properly. Third, several colleagues raised concerns about the documentation. Each section now has one owner, and the drafts are due on Friday. Notes from the meeting were sent to everyone the same day. [[slnc 1000]]"
DE_TEXT="[[slnc 1000]] Die Besprechung am Morgen behandelte drei Themen. Zuerst wurde das Budget für das nächste Quartal ohne Änderungen genehmigt. Danach wurde der Liefertermin um eine Woche verschoben, damit die Tests sauber abgeschlossen werden können. Außerdem äußerten mehrere Kollegen Bedenken zur Dokumentation. Jeder Abschnitt bekommt nun einen verantwortlichen Autor, und die Entwürfe sind am Freitag fällig. Die Notizen wurden noch am selben Tag an alle Teilnehmer verschickt. [[slnc 1000]]"
FR_TEXT="[[slnc 1000]] La réunion du matin a couvert trois sujets. D'abord, le budget du trimestre prochain a été approuvé sans modification. Ensuite, la date de livraison a été repoussée d'une semaine, afin que les tests se terminent correctement. Enfin, plusieurs collègues ont exprimé des inquiétudes au sujet de la documentation. Chaque section a maintenant un responsable, et les brouillons sont attendus vendredi. Les notes ont été envoyées à tous les participants le même jour. [[slnc 1000]]"

gen() { # gen <lang> <voice> <text>
  local lang=$1 voice=$2 text=$3
  say -v "$voice" -o "audio/$lang.tmp.aiff" "$text"
  ffmpeg -y -loglevel error -i "audio/$lang.tmp.aiff" -map_metadata -1 -fflags +bitexact -ar 16000 -ac 1 -c:a pcm_s16le "audio/$lang.wav"
  rm -f "audio/$lang.tmp.aiff"
  echo "$lang: voice=$voice -> audio/$lang.wav"
}

gen en "$EN_VOICE" "$EN_TEXT"
gen de "$DE_VOICE" "$DE_TEXT"
gen fr "$FR_VOICE" "$FR_TEXT"
