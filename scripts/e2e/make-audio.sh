#!/usr/bin/env bash
# Generate 16 kHz mono WAV test speech (en, de, fr, es, it, pt) with macOS say.
# Output: scripts/e2e/audio/{en,de,fr,es,it,pt}.wav (gitignored).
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
ES_VOICE=$(pick "Mónica" "Paulina")
IT_VOICE=$(pick "Alice" "Flo (Italian (Italy))")
PT_VOICE=$(pick "Luciana" "Joana")

EN_TEXT="[[slnc 1000]] The morning meeting covered three topics. First, the budget for next quarter was approved without changes. Second, the release date moved by one week, so testing can finish properly. Third, several colleagues raised concerns about the documentation. Each section now has one owner, and the drafts are due on Friday. Notes from the meeting were sent to everyone the same day. [[slnc 1000]]"
DE_TEXT="[[slnc 1000]] Die Besprechung am Morgen behandelte drei Themen. Zuerst wurde das Budget für das nächste Quartal ohne Änderungen genehmigt. Danach wurde der Liefertermin um eine Woche verschoben, damit die Tests sauber abgeschlossen werden können. Außerdem äußerten mehrere Kollegen Bedenken zur Dokumentation. Jeder Abschnitt bekommt nun einen verantwortlichen Autor, und die Entwürfe sind am Freitag fällig. Die Notizen wurden noch am selben Tag an alle Teilnehmer verschickt. [[slnc 1000]]"
FR_TEXT="[[slnc 1000]] La réunion du matin a couvert trois sujets. D'abord, le budget du trimestre prochain a été approuvé sans modification. Ensuite, la date de livraison a été repoussée d'une semaine, afin que les tests se terminent correctement. Enfin, plusieurs collègues ont exprimé des inquiétudes au sujet de la documentation. Chaque section a maintenant un responsable, et les brouillons sont attendus vendredi. Les notes ont été envoyées à tous les participants le même jour. [[slnc 1000]]"
ES_TEXT="[[slnc 1000]] La reunión de la mañana trató tres temas. Primero, el presupuesto del próximo trimestre se aprobó sin cambios. Después, la fecha de entrega se retrasó una semana, para que las pruebas terminen correctamente. Por último, varios compañeros expresaron dudas sobre la documentación. Cada sección tiene ahora un responsable, y los borradores se entregan el viernes. Las notas se enviaron a todos los participantes el mismo día. [[slnc 1000]]"
IT_TEXT="[[slnc 1000]] La riunione del mattino ha trattato tre argomenti. Prima di tutto, il bilancio del prossimo trimestre è stato approvato senza modifiche. Poi la data di consegna è stata spostata di una settimana, in modo che i test possano finire correttamente. Infine, diversi colleghi hanno espresso dubbi sulla documentazione. Ogni sezione ha ora un responsabile, e le bozze sono attese per venerdì. Le note sono state inviate a tutti i partecipanti lo stesso giorno. [[slnc 1000]]"
PT_TEXT="[[slnc 1000]] A reunião da manhã tratou de três assuntos. Primeiro, o orçamento do próximo trimestre foi aprovado sem alterações. Depois, a data de entrega foi adiada por uma semana, para que os testes terminem corretamente. Por fim, vários colegas expressaram dúvidas sobre a documentação. Cada seção tem agora um responsável, e os rascunhos devem ser entregues na sexta-feira. As notas foram enviadas a todos os participantes no mesmo dia. [[slnc 1000]]"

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
gen es "$ES_VOICE" "$ES_TEXT"
gen it "$IT_VOICE" "$IT_TEXT"
gen pt "$PT_VOICE" "$PT_TEXT"
