import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import 'ui.dart';

/// A question stem split into its lead sentence and a labelled list ("…: 1. அரண் 2. அவலம் …" or "க. … உ. …").
class StemParts {
  const StemParts(this.lead, this.items, {this.itemLabels = const [], this.letters = const [], this.letterLabels = const [], this.ask = ''});
  final String lead;

  /// The list items in order; empty when the stem has no such list.
  final List<String> items;

  /// Each item's label as the question writes it: "1", "க", "௧", "அ" …
  final List<String> itemLabels;

  /// A second column after the list ("a. இயைபு b. மோனை …"), for match-the-following.
  final List<String> letters;
  final List<String> letterLabels;

  /// The question asked after the list ("சரியான கூற்றுகள் எவை?"), shown below it; often empty.
  final String ask;
}

/// A row of a match-the-following option: the stem item's label and the value matched to it.
typedef MatchRow = ({String label, String value});

// A label ("1", "a", "க", "௧", "அ" …) then "." or ")" at the start, or after a space, colon or comma,
// and followed by a space. "(1)" works too.
final _marker = RegExp(r'(?<=^|[\s:;,])\(?([0-9]{1,2}|[a-h]|[஀-௿]{1,3})[.)](?=\s)');

/// Label runs for the list, tried in this order. Tamil papers number with letters that look like
/// Tamil numerals (க உ ங ச …), with the numerals themselves (௧ ௨ ௩ …) or with vowels (அ ஆ இ …).
final _itemRuns = <List<String>>[
  [for (var i = 1; i <= 20; i++) '$i'],
  ['க', 'உ', 'ங', 'ச', 'ரு', 'சா', 'எ', 'அ', 'கூ'],
  ['௧', '௨', '௩', '௪', '௫', '௬', '௭', '௮', '௯'],
  ['அ', 'ஆ', 'இ', 'ஈ', 'உ', 'ஊ', 'எ', 'ஏ'],
];
// Labels for a second column after the list.
final _columnRuns = <List<String>>[
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
  ['அ', 'ஆ', 'இ', 'ஈ', 'உ', 'ஊ', 'எ', 'ஏ'],
];

// " – " / " — " / " - " between the matched values in an option.
final _matchSeparator = RegExp(r'\s+[–—-]\s+');
// One pair of a "1-b, 2-a, 3-c" option: item label (or Tamil number word), a dash, its match.
final _pair = RegExp(r'^(\S+?)\s*[–—-]\s*(.+)$');
// The last sentence of the last item, when it is the actual question about the list.
final _ask = RegExp(
  r'^(.*?[.!?।])\s+([^.!?।]*(?:\?|தேர்ந்தெடு|எவை|எது|எத்தனை|கண்டறி|\bwhich\b|\bchoose\b|\bselect\b|\bidentify\b|\bpick\b)[^.!?।]*[.?]?)$',
  dotAll: true,
  caseSensitive: false,
);
// Same, when no full stop comes before it: "… திருவந்தாதி சரியான இணைகளைத் தேர்ந்தெடுக்கவும்."
final _askNoStop = RegExp(
  r'^(.*?\S)\s+((?:சரியான|சரியாகப்|சரியாக|பொருத்தமான|தவறான|பொருந்தாத|which|choose|select|identify)\s[^.!?।]*(?:\?|தேர்ந்தெடுக்கவும்|எவை|எது)\s*[.?]?)$',
  dotAll: true,
  caseSensitive: false,
);
const _tamilNumbers = ['ஒன்று', 'இரண்டு', 'மூன்று', 'நான்கு', 'ஐந்து', 'ஆறு'];

typedef _Run = ({int start, List<String> pieces, List<String> labels});

/// Pieces of [text] after markers following one of [runs] in order (1, 2, 3 … or க, உ, ங …);
/// null when no run has at least two non-empty pieces.
_Run? _findRun(String text, List<List<String>> runs) {
  final all = _marker.allMatches(text).toList();
  for (final labels in runs) {
    final markers = <RegExpMatch>[];
    for (final match in all) {
      if (markers.length < labels.length && match.group(1) == labels[markers.length]) markers.add(match);
    }
    if (markers.length < 2) continue;
    final pieces = <String>[];
    for (var i = 0; i < markers.length; i++) {
      final end = i + 1 < markers.length ? markers[i + 1].start : text.length;
      pieces.add(text.substring(markers[i].end, end).trim().replaceFirst(RegExp(r'[,;]$'), '').trim());
    }
    if (pieces.any((piece) => piece.isEmpty)) continue;
    return (start: markers.first.start, pieces: pieces, labels: labels.sublist(0, markers.length));
  }
  return null;
}

/// Finds the labelled list in the stem. Needs at least two items; otherwise the whole stem is the lead.
StemParts splitStem(String stem) {
  final text = stem.trim();
  final run = _findRun(text, _itemRuns);
  if (run == null) return StemParts(text, const []);
  final items = [...run.pieces];
  // "1. சுடர்–சுவர் 2. … 3. மனம்–தினம்  a. இயைபு  b. மோனை  c. எதுகை": the letters are a second column.
  final column = _findRun(items.last, _columnRuns.where((labels) => labels.first != run.labels.first).toList());
  final letters = <String>[];
  final letterLabels = <String>[];
  if (column != null && column.start > 0) {
    items[items.length - 1] = items.last.substring(0, column.start).trim();
    letters.addAll(column.pieces);
    letterLabels.addAll(column.labels);
  }
  // "… 3. கடைசிக் கூற்று. சரியான கூற்றுகள் எவை?": the closing question goes below the list.
  final tail = letters.isNotEmpty ? letters : items;
  var ask = '';
  final asked = _ask.firstMatch(tail.last) ?? _askNoStop.firstMatch(tail.last);
  if (asked != null && asked.group(2)!.length <= 140) {
    tail[tail.length - 1] = asked.group(1)!.trim();
    ask = asked.group(2)!.trim();
  }
  return StemParts(
    text.substring(0, run.start).trim(),
    items,
    itemLabels: run.labels,
    letters: letters,
    letterLabels: letterLabels,
    ask: ask,
  );
}

/// For a match-the-following option ("பாதுகாப்பிடம் – துன்பநிலை – உறுதி – முறை" or "1-b, 2-a, 3-c"),
/// one row per stem item: its label and the value matched to it. Null when the option is not that shape.
List<MatchRow>? optionMatches(String stem, String option) {
  final stemParts = splitStem(stem);
  final count = stemParts.items.length;
  if (count < 2) return null;
  final labels = stemParts.itemLabels;
  final parts = option.trim().split(_matchSeparator).map((part) => part.trim()).toList();
  if (parts.length == count && parts.every((part) => part.isNotEmpty)) {
    return [for (var i = 0; i < count; i++) (label: labels[i], value: parts[i])];
  }
  // "1-b, 2-a, 3-c" or "ஒன்று–b, இரண்டு–c, மூன்று–a": labelled in order, so row i is item i's match.
  final pairs = option.trim().split(RegExp(r'\s*,\s*'));
  if (pairs.length != count) return null;
  final rows = <MatchRow>[];
  for (var i = 0; i < pairs.length; i++) {
    final match = _pair.firstMatch(pairs[i]);
    final name = match?.group(1);
    final known = name == labels[i] || name == '${i + 1}' || (i < _tamilNumbers.length && name == _tamilNumbers[i]);
    if (match == null || !known) return null;
    final value = match.group(2)!.trim();
    // A label from the stem's second column also shows its text: "b. மோனை".
    final letter = stemParts.letterLabels.indexOf(value);
    rows.add((label: labels[i], value: letter >= 0 ? '$value. ${stemParts.letters[letter]}' : value));
  }
  return rows;
}

/// The stem as plain text with each list item on its own line (for result and review lists).
String stemAsLines(String stem) {
  final parts = splitStem(stem);
  if (parts.items.isEmpty) return parts.lead;
  return [
    if (parts.lead.isNotEmpty) parts.lead,
    for (var i = 0; i < parts.items.length; i++) '${parts.itemLabels[i]}. ${parts.items[i]}',
    for (var i = 0; i < parts.letters.length; i++) '${parts.letterLabels[i]}. ${parts.letters[i]}',
    if (parts.ask.isNotEmpty) parts.ask,
  ].join('\n');
}

/// The question on the answering screens: lead sentence, then the numbered items one per row.
class QuestionStem extends StatelessWidget {
  const QuestionStem(this.stem, {super.key});
  final String stem;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final parts = splitStem(stem);
    final lead = tx(parts.lead, color: palette.ink, size: 18, weight: w700, lineHeight: 26);
    if (parts.items.isEmpty) return lead;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (parts.lead.isNotEmpty) ...[lead, gap(12)],
      Container(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
        decoration: BoxDecoration(
          color: palette.greenSoft,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: palette.line),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (var i = 0; i < parts.items.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                MatchNumber.letter(parts.itemLabels[i]),
                gap(10),
                Expanded(child: tx(parts.items[i], color: palette.ink, size: 16.5, weight: w700, lineHeight: 24)),
              ]),
            ),
          for (var i = 0; i < parts.letters.length; i++)
            Padding(
              padding: EdgeInsets.only(bottom: 6, top: i == 0 ? 6 : 0),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                MatchNumber.letter(parts.letterLabels[i]),
                gap(10),
                Expanded(child: tx(parts.letters[i], color: palette.ink, size: 16.5, weight: w600, lineHeight: 24)),
              ]),
            ),
        ]),
      ),
      if (parts.ask.isNotEmpty) ...[gap(12), tx(parts.ask, color: palette.ink, size: 17, weight: w700, lineHeight: 25)],
    ]);
  }
}

/// Small round number tying an option's value to the stem's item with the same number.
class MatchNumber extends StatelessWidget {
  const MatchNumber(int number, {super.key}) : label = '$number';
  const MatchNumber.letter(this.label, {super.key});
  final String label;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      width: 24,
      height: 24,
      margin: const EdgeInsets.only(top: 1),
      alignment: Alignment.center,
      decoration: BoxDecoration(shape: BoxShape.circle, color: palette.elevated, border: Border.all(color: palette.line)),
      child: tx(label, color: palette.primary, size: 12.5, weight: w800),
    );
  }
}
