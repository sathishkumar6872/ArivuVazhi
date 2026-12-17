import 'dart:async';

import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/nav.dart';
import '../widgets/glass.dart';
import '../widgets/ui.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.user, required this.go, required this.logout, required this.onUser});
  final Student user;
  final Go go;
  final Future<void> Function() logout;
  final ValueChanged<Student> onUser;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

/// Parts of the profile that make it complete, with the nudge shown while each is missing.
/// Returns (percent done, first missing nudge or '').
(int, String) profileCompletion(Student user) {
  final checks = [
    (user.firstName.trim().isNotEmpty, 'Add your name'),
    (user.primaryExamId.isNotEmpty, 'Pick the exam you are preparing for'),
    (user.phone.trim().isNotEmpty, 'Add your mobile number'),
    (user.education.isNotEmpty, 'Add your education'),
  ];
  final done = checks.where((check) => check.$1).length;
  final missing = checks.where((check) => !check.$1).map((check) => check.$2);
  return ((done * 100 / checks.length).round(), missing.isEmpty ? '' : missing.first);
}

class _ProfileScreenState extends State<ProfileScreen> with SafeState {
  final ScrollController scroll = ScrollController(); // the header band scrolls with the page
  String examName = '';
  Map<String, dynamic>? stats;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(ProfileScreen old) {
    super.didUpdateWidget(old);
    if (old.user.primaryExamId != widget.user.primaryExamId) _loadExam();
  }

  @override
  void dispose() {
    scroll.dispose();
    super.dispose();
  }

  // Both are extras on this page: if they fail the page still works, so errors stay quiet.
  void _load() {
    _loadExam();
    api('/analytics').then((value) => safe(() => stats = asMap(value))).catchError((_) {});
  }

  void _loadExam() {
    final id = widget.user.primaryExamId;
    if (id.isEmpty) {
      safe(() => examName = '');
      return;
    }
    api('/exams').then((items) {
      final exam = asList(items).cast<dynamic>().firstWhere((item) => str(item['id']) == id, orElse: () => null);
      safe(() => examName = exam == null ? '' : str(exam['name']));
    }).catchError((_) {});
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final user = widget.user;
    final go = widget.go;
    final s = stats;
    final attempted = s == null ? null : numOf(s['attempted']).toInt();
    final accuracy = s == null ? null : numOf(s['accuracy']).toInt();
    final streak = s == null ? user.streak : numOf(s['streak'] ?? user.streak).toInt();
    final (percent, nudge) = profileCompletion(user);
    final quick = [
      ('Analytics', attempted != null && attempted > 0 ? '$accuracy% accuracy' : 'See your progress', Icons.bar_chart_rounded, Accent.blue, 'analytics'),
      ('Notes', 'Your saved notes', Icons.description, Accent.green, 'notes'),
      ('Bookmarks', 'Saved questions', Icons.bookmark, Accent.orange, 'bookmarks'),
      ('Achievements', 'Your milestones', Icons.emoji_events, Accent.purple, 'achievements'),
    ];
    // Edit profile opens from the pencil on the card above; notifications from the bell on Home.
    final rows = [
      ('Settings', 'Theme, notifications, privacy', Icons.settings_outlined, 'settings'),
      ('AI learning memory', 'What the AI Tutor remembers about you', Icons.auto_awesome_outlined, 'aiMemory'),
      ('Help and support', 'Questions, feedback and app problems', Icons.help_outline, 'support'),
    ];
    String lang(String code) => code == 'ta' ? 'தமிழ்' : 'English';
    final top = MediaQuery.of(context).padding.top;
    final screen = AppScreen(controller: scroll, children: [
      Padding(
        padding: const EdgeInsets.only(top: 4, bottom: 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          tx(context.t('Profile'), color: Colors.white, size: 28, weight: w800),
          gap(2),
          tx(context.t('Manage your account and preferences'), color: const Color(0xFFDCEBFF), size: 14),
        ]),
      ),
      HeroCard(
        art: HeroArt.profile,
        margin: const EdgeInsets.only(bottom: 14),
        padding: const EdgeInsets.fromLTRB(16, 16, 14, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            _PhotoButton(
              onTap: () => unawaited(changeProfilePhoto(context, user, widget.onUser)),
              child: Container(
                width: 64,
                height: 64,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: const LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [Color(0xFFF2F8FF), Color(0xFFBFDCFF)],
                  ),
                  border: Border.all(color: Colors.white, width: 3),
                  boxShadow: const [BoxShadow(color: Color(0x5519BFFF), blurRadius: 16, spreadRadius: -2)],
                ),
                child: ProfileAvatar(
                  version: user.photoVersion,
                  fallback: tx(user.firstName.trim().isNotEmpty ? user.firstName.trim().characters.first.toUpperCase() : 'A',
                      color: const Color(0xFF102A56), size: 26, weight: w800),
                ),
              ),
            ),
            gap(14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                tx('${user.firstName} ${user.lastName}'.trim(), color: Colors.white, size: 19, weight: w800, lines: 2),
                gap(2),
                tx(user.email, color: const Color(0xFFDCEBFF), size: 13, lines: 1),
              ]),
            ),
            gap(6),
            Tap(
              label: context.t('Edit profile'),
              onTap: () => go(AppRoute('editProfile')),
              child: Container(
                width: 40,
                height: 40,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: const Color(0xF2DCEBFF),
                  shape: BoxShape.circle,
                  border: Border.all(color: const Color(0x99FFFFFF)),
                ),
                child: const Icon(Icons.edit_outlined, size: 19, color: Color(0xFF123B78)),
              ),
            ),
          ]),
          gap(12),
          Wrap(spacing: 6, runSpacing: 6, children: [
            if (user.primaryExamId.isEmpty)
              _HeroChip(icon: Icons.flag_outlined, label: 'Pick your exam', onTap: () => go(AppRoute('editProfile')))
            else if (examName.isNotEmpty)
              _HeroChip(icon: Icons.school_outlined, label: examName),
            _HeroChip(icon: Icons.translate, label: 'App: ${lang(user.appLanguage)}'),
            _HeroChip(icon: Icons.quiz_outlined, label: 'Questions: ${lang(user.language)}'),
          ]),
          gap(14),
          Container(height: 1, color: const Color(0x337DB4FF)),
          gap(12),
          Row(children: [
            _HeroStat(value: '$streak', label: streak == 1 ? 'Day streak' : 'Days streak', icon: Icons.local_fire_department),
            _HeroStat(value: attempted == null ? '–' : '$attempted', label: 'Questions done', icon: Icons.task_alt),
            _HeroStat(
              value: attempted == null || attempted == 0 ? '–' : '$accuracy%',
              label: 'Accuracy',
              icon: Icons.track_changes,
            ),
          ]),
        ]),
      ),
      if (percent < 100)
        AppCard(
          marginBottom: 14,
          onPress: () => go(AppRoute('editProfile')),
          child: Row(children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(color: palette.greenSoft, borderRadius: BorderRadius.circular(12)),
              child: Icon(Icons.person_add_alt_1_outlined, size: 21, color: palette.dark ? palette.ink : palette.primary),
            ),
            gap(12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: tx('Profile $percent% complete', color: palette.ink, weight: w800)),
                  Icon(Icons.chevron_right, size: 22, color: palette.muted),
                ]),
                tx('$nudge. It helps your AI Tutor guide you better.', color: palette.muted, size: 12.5),
                ProgressBar(value: percent),
              ]),
            ),
          ]),
        ),
      Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: tx('Quick access', color: palette.primary, size: 19, weight: w800),
      ),
      Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: GridRows(columns: 2, spacing: 10, runSpacing: 10, children: [
          for (final (label, detail, icon, accent, route) in quick)
            _QuickTile(label: context.t(label), detail: detail, icon: icon, accent: accent, onTap: () => go(AppRoute(route))),
        ]),
      ),
      AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
        marginBottom: 14,
        child: Column(children: [
          for (var i = 0; i < rows.length; i++)
            Tap(
              label: rows[i].$1,
              onTap: () => go(AppRoute(rows[i].$4)),
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 11),
                decoration: BoxDecoration(border: i > 0 ? Border(top: BorderSide(color: palette.line)) : null),
                child: Row(children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(color: palette.greenSoft, borderRadius: BorderRadius.circular(12)),
                    child: Icon(rows[i].$3, size: 21, color: palette.dark ? palette.ink : palette.primary),
                  ),
                  gap(14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      tx(context.t(rows[i].$1), color: palette.ink, weight: w700),
                      tx(rows[i].$2, color: palette.muted, size: 12.5, lines: 1),
                    ]),
                  ),
                  Icon(Icons.chevron_right, size: 22, color: palette.muted),
                ]),
              ),
            ),
        ]),
      ),
      Tap(
        label: 'Logout',
        onTap: () => unawaited(showConfirm(
          context,
          title: 'Log out?',
          body: 'This device will forget the session. You can sign in again.',
          confirm: 'Logout',
          cancel: 'Stay',
          danger: true,
          onConfirm: widget.logout,
        )),
        child: Container(
          padding: const EdgeInsets.all(15),
          decoration: BoxDecoration(color: palette.dangerSoft, borderRadius: BorderRadius.circular(18)),
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(Icons.power_settings_new, size: 22, color: palette.danger),
            gap(8),
            tx(context.t('Logout'), color: palette.danger, weight: w800, size: 16),
          ]),
        ),
      ),
    ]);
    // Navy band behind the title, as on Home; it moves with the list.
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Stack(children: [
        Positioned(
          top: 0,
          left: 0,
          right: 0,
          child: AnimatedBuilder(
            animation: scroll,
            builder: (context, child) => Transform.translate(
              offset: Offset(0, scroll.hasClients ? -scroll.offset.clamp(0, 2000).toDouble() : 0),
              child: child,
            ),
            child: HeaderBand(height: top + 210),
          ),
        ),
        screen,
      ]),
    );
  }
}

/// Small glass chip on the profile card (exam goal, languages).
class _HeroChip extends StatelessWidget {
  const _HeroChip({required this.icon, required this.label, this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final chip = Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0x2EFFFFFF),
        borderRadius: BorderRadius.circular(99),
        border: Border.all(color: const Color(0x4DFFFFFF)),
      ),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 14, color: const Color(0xFF8FE3FF)),
        gap(5),
        Flexible(child: tx(label, color: Colors.white, size: 12, weight: w700, lines: 1)),
        if (onTap != null) ...[gap(2), const Icon(Icons.chevron_right, size: 14, color: Colors.white)],
      ]),
    );
    return onTap == null ? chip : Tap(label: label, onTap: onTap, child: chip);
  }
}

/// The profile photo filling its round frame, or [fallback] (the first letter) while there is none or it loads.
class ProfileAvatar extends StatefulWidget {
  const ProfileAvatar({super.key, required this.version, required this.fallback});
  final String version;
  final Widget fallback;

  @override
  State<ProfileAvatar> createState() => _ProfileAvatarState();
}

class _ProfileAvatarState extends State<ProfileAvatar> with SafeState {
  Uint8List? bytes;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(ProfileAvatar old) {
    super.didUpdateWidget(old);
    if (old.version != widget.version) _load();
  }

  void _load() {
    final version = widget.version;
    if (version.isEmpty) {
      bytes = null;
      return;
    }
    profilePhoto(version).then((value) {
      if (widget.version == version) safe(() => bytes = value);
    });
  }

  @override
  Widget build(BuildContext context) {
    final photo = widget.version.isEmpty ? null : bytes;
    if (photo == null) return widget.fallback;
    return ClipOval(
      child: Image.memory(photo, fit: BoxFit.cover, width: double.infinity, height: double.infinity, gaplessPlayback: true),
    );
  }
}

/// Wraps an avatar so tapping it changes the photo; a small camera badge shows that it can.
class _PhotoButton extends StatelessWidget {
  const _PhotoButton({required this.child, required this.onTap});
  final Widget child;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Tap(
      label: context.t('Change profile photo'),
      onTap: onTap,
      child: Stack(clipBehavior: Clip.none, children: [
        child,
        Positioned(
          right: -2,
          bottom: -2,
          child: Container(
            width: 24,
            height: 24,
            decoration: BoxDecoration(
              color: palette.primary,
              shape: BoxShape.circle,
              border: Border.all(color: Colors.white, width: 2),
            ),
            child: const Icon(Icons.photo_camera, size: 13, color: Colors.white),
          ),
        ),
      ]),
    );
  }
}

/// Take, choose or remove the profile photo. Saves at once and tells the app about the updated student.
Future<void> changeProfilePhoto(BuildContext context, Student user, ValueChanged<Student> onUser) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  String choice = '';
  await showSheet(
    context,
    title: context.t('Profile photo'),
    builder: (sheet) {
      void pick(String value) {
        choice = value;
        Navigator.of(sheet).pop();
      }

      return Column(children: [
        _SettingsLink(icon: Icons.photo_camera_outlined, title: 'Take a photo', subtitle: 'Use your camera', onTap: () => pick('camera')),
        _SettingsLink(
          icon: Icons.photo_library_outlined,
          title: 'Choose from gallery',
          subtitle: 'Pick a photo saved on your phone',
          divider: true,
          onTap: () => pick('gallery'),
        ),
        if (user.photoVersion.isNotEmpty)
          _SettingsLink(
            icon: Icons.delete_outline,
            title: 'Remove photo',
            subtitle: 'Show the first letter of your name instead',
            danger: true,
            divider: true,
            onTap: () => pick('remove'),
          ),
      ]);
    },
  );
  if (choice.isEmpty) return;
  void say(String text) => messenger
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 3)));
  try {
    if (choice == 'remove') {
      onUser(await removeProfilePhoto());
      say('Photo removed');
      return;
    }
    // The picker shrinks the photo, so it uploads fast and fits the server limit.
    final file = await ImagePicker().pickImage(
      source: choice == 'camera' ? ImageSource.camera : ImageSource.gallery,
      maxWidth: 512,
      maxHeight: 512,
      imageQuality: 80,
      preferredCameraDevice: CameraDevice.front,
    );
    if (file == null) return;
    say('Saving your photo…');
    onUser(await uploadProfilePhoto(await file.readAsBytes()));
    say('Profile photo updated');
  } catch (err) {
    say(err is ApiError ? err.message : 'Could not update the photo. Please try again.');
  }
}

/// One number on the profile card: streak, questions done, accuracy.
class _HeroStat extends StatelessWidget {
  const _HeroStat({required this.value, required this.label, required this.icon});
  final String value;
  final String label;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(children: [
        Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 16, color: const Color(0xFF8FE3FF)),
          gap(4),
          tx(value, color: Colors.white, size: 18, weight: w800),
        ]),
        gap(2),
        tx(label, color: const Color(0xFFDCEBFF), size: 11.5, lines: 1),
      ]),
    );
  }
}

/// Wide quick-access tile: tinted icon, name and a short line under it.
class _QuickTile extends StatelessWidget {
  const _QuickTile({required this.label, required this.detail, required this.icon, required this.accent, required this.onTap});
  final String label;
  final String detail;
  final IconData icon;
  final Accent accent;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final color = accents[accent]!;
    return Tap(
      label: label,
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(18),
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: palette.dark
                ? [Color.alphaBlend(color.withAlpha(0x40), palette.inset), Color.alphaBlend(color.withAlpha(0x14), palette.inset)]
                : [Color.alphaBlend(color.withAlpha(0x1F), const Color(0xCCFFFFFF)), Color.alphaBlend(color.withAlpha(0x0A), const Color(0x8CFFFFFF))],
          ),
          border: Border.all(color: color.withAlpha(palette.dark ? 0x59 : 0x1F)),
        ),
        child: Row(children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(shape: BoxShape.circle, color: color.withAlpha(palette.dark ? 0x38 : 0x1F)),
            child: Icon(icon, size: 21, color: palette.dark ? Color.lerp(color, Colors.white, 0.22) : color),
          ),
          gap(10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              tx(label, color: palette.ink, size: 14, weight: w700, lines: 1),
              tx(detail, color: palette.muted, size: 11.5, lines: 1),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// Mobile number check for the profile: empty is fine; otherwise 10 to 13 digits (an optional
/// leading + and spaces or dashes are allowed). Returns the problem, or null when it is fine.
String? phoneProblem(String value) {
  final text = value.trim();
  if (text.isEmpty) return null;
  if (!RegExp(r'^\+?[0-9 \-]+$').hasMatch(text)) return 'Use digits only, like 98765 43210.';
  final digits = text.replaceAll(RegExp(r'[^0-9]'), '').length;
  return digits < 10 || digits > 13 ? 'Enter a 10-digit mobile number.' : null;
}

/// A four-digit year between 1950 and next year. Returns the problem, or null when it is fine.
String? yearProblem(String value, {bool required = true}) {
  final text = value.trim();
  if (text.isEmpty) return required ? 'Enter the year.' : null;
  final year = int.tryParse(text);
  final next = DateTime.now().year + 1;
  return year == null || text.length != 4 || year < 1950 || year > next ? 'Enter a year like 2022.' : null;
}

class EditProfileScreen extends StatefulWidget {
  const EditProfileScreen({super.key, required this.user, required this.onUser, required this.back});
  final Student user;
  final ValueChanged<Student> onUser;
  final VoidCallback back;

  @override
  State<EditProfileScreen> createState() => _EditProfileScreenState();
}

/// Each part of the profile updates on its own: tap a row, change it in a small sheet, save.
/// Languages and the exam goal save as soon as they are picked. No long form, no Save at the bottom.
class _EditProfileScreenState extends State<EditProfileScreen> with SafeState {
  List<dynamic>? exams;
  String examsError = '';

  /// Section that just saved (shows a short "Saved" tick) and section saving right now.
  String saved = '';
  String busy = '';
  String error = '';
  Timer? _savedTimer;

  @override
  void initState() {
    super.initState();
    _loadExams();
  }

  @override
  void dispose() {
    _savedTimer?.cancel();
    super.dispose();
  }

  void _loadExams() {
    setState(() => examsError = '');
    api('/exams').then((items) => safe(() => exams = asList(items))).catchError((err) => safe(() => examsError = errorText(err)));
  }

  /// Runs one update; returns a message when it failed (null when saved).
  Future<String?> _save(String section, Future<dynamic> Function() request) async {
    setState(() {
      busy = section;
      error = '';
    });
    try {
      widget.onUser(Student.fromJson(await request()));
      _savedTimer?.cancel();
      safe(() => saved = section);
      _savedTimer = Timer(const Duration(seconds: 2), () => safe(() => saved = ''));
      return null;
    } catch (err) {
      return errorText(err, 'Could not save. Try again.');
    } finally {
      safe(() => busy = '');
    }
  }

  /// Instant changes (language, exam goal): a failure is shown on the page.
  Future<void> _saveNow(String section, Future<dynamic> Function() request) async {
    final problem = await _save(section, request);
    if (problem != null) safe(() => error = problem);
  }

  Future<dynamic> _patch(Map<String, dynamic> body) => api('/profile', method: 'PATCH', body: body);

  List<Map<String, String>> get _education => widget.user.education
      .map((row) => {'level': str(row['level']), 'institution': str(row['institution']), 'year': str(row['year'])})
      .toList();

  List<Map<String, String>> get _attempts => widget.user.examHistory
      .map((row) => {'examName': str(row['examName']), 'year': str(row['year']), 'result': str(row['result'])})
      .toList();

  // ------------------------------------------------------------------ sheets

  void _editName() {
    final user = widget.user;
    _openForm(
      title: 'Your name',
      fields: const [
        _FormField('firstName', 'First name', icon: Icons.person_outline),
        _FormField('lastName', 'Last name'),
      ],
      initial: {'firstName': user.firstName, 'lastName': user.lastName},
      onSave: (v) async {
        if (v['firstName']!.trim().isEmpty) return 'Enter your first name.';
        return _save('personal', () => _patch({'firstName': v['firstName']!.trim(), 'lastName': v['lastName']!.trim()}));
      },
    );
  }

  void _editPhone() {
    _openForm(
      title: 'Mobile number',
      fields: const [_FormField('phone', 'Mobile number', icon: Icons.call_outlined, keyboard: FieldKeyboard.phone, placeholder: '98765 43210')],
      initial: {'phone': widget.user.phone},
      onSave: (v) async {
        final problem = phoneProblem(v['phone']!);
        if (problem != null) return problem;
        return _save('personal', () => _patch({'phone': v['phone']!.trim()}));
      },
    );
  }

  void _editEducation([int? index]) {
    final rows = _education;
    _openForm(
      title: index == null ? 'Add education' : 'Education',
      fields: const [
        _FormField('level', 'Course', placeholder: 'B.A., B.Sc., Diploma, 12th…'),
        _FormField('institution', 'School / college'),
        _FormField('year', 'Year completed', keyboard: FieldKeyboard.number, placeholder: '2022'),
      ],
      initial: index == null ? const {'level': '', 'institution': '', 'year': ''} : rows[index],
      onSave: (v) async {
        final row = {for (final entry in v.entries) entry.key: entry.value.trim()};
        if (row['level']!.isEmpty || row['institution']!.isEmpty) return 'Enter the course and the school or college.';
        final problem = yearProblem(row['year']!);
        if (problem != null) return problem;
        final next = [...rows];
        index == null ? next.add(row) : next[index] = row;
        return _save('education', () => _patch({'education': next}));
      },
      onRemove: index == null ? null : () => _save('education', () => _patch({'education': [...rows]..removeAt(index)})),
    );
  }

  void _editAttempt([int? index]) {
    final rows = _attempts;
    _openForm(
      title: index == null ? 'Add a previous attempt' : 'Previous attempt',
      fields: const [
        _FormField('examName', 'Exam', placeholder: 'TNPSC Group IV'),
        _FormField('year', 'Year', keyboard: FieldKeyboard.number, placeholder: '2024'),
        _FormField('result', 'Result', placeholder: 'Attempted, cleared prelims…'),
      ],
      initial: index == null ? const {'examName': '', 'year': '', 'result': ''} : rows[index],
      onSave: (v) async {
        final row = {for (final entry in v.entries) entry.key: entry.value.trim()};
        if (row['examName']!.isEmpty) return 'Enter the exam name.';
        final problem = yearProblem(row['year']!, required: false);
        if (problem != null) return problem;
        if (row['result']!.isEmpty) row['result'] = 'attempted';
        final next = [...rows];
        index == null ? next.add(row) : next[index] = row;
        return _save('attempts', () => _patch({'examHistory': next}));
      },
      onRemove: index == null ? null : () => _save('attempts', () => _patch({'examHistory': [...rows]..removeAt(index)})),
    );
  }

  void _openForm({
    required String title,
    required List<_FormField> fields,
    required Map<String, String> initial,
    required Future<String?> Function(Map<String, String> values) onSave,
    Future<String?> Function()? onRemove,
  }) {
    unawaited(showSheet(
      context,
      title: context.t(title),
      builder: (sheetContext) => _FormSheet(fields: fields, initial: initial, onSave: onSave, onRemove: onRemove),
    ));
  }

  void _pickExam() {
    final list = exams ?? const [];
    unawaited(showSheet(
      context,
      title: context.t('Exam goal'),
      builder: (sheetContext) {
        final palette = context.palette;
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          tx('Practice, mocks and your study plan follow this exam.', color: palette.muted, size: 13),
          gap(10),
          for (final exam in list)
            Builder(builder: (_) {
              final id = str(exam['id']);
              final current = id == widget.user.primaryExamId;
              return AppCard(
                marginBottom: 8,
                color: current ? palette.greenSoft : null,
                borderColor: current ? palette.green : null,
                onPress: () {
                  Navigator.of(sheetContext).pop();
                  if (!current) unawaited(_saveNow('exam', () => api('/exams/$id/select', method: 'POST', body: {'primary': true})));
                },
                child: Row(children: [
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      tx(str(exam['name']), color: palette.ink, weight: w700),
                      if (str(exam['authority']).isNotEmpty) tx(str(exam['authority']), color: palette.muted, size: 12),
                    ]),
                  ),
                  if (current) Icon(Icons.check_circle, size: 22, color: palette.green),
                ]),
              );
            }),
        ]);
      },
    ));
  }

  // ------------------------------------------------------------------ page

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final user = widget.user;
    final prefs = user.preferences;
    final name = '${user.firstName} ${user.lastName}'.trim();
    final exam = (exams ?? const []).cast<dynamic>().firstWhere((item) => str(item['id']) == user.primaryExamId, orElse: () => null);
    final education = _education;
    final attempts = _attempts;

    return AppScreen(children: [
      Header(title: context.t('Edit profile'), subtitle: 'Tap any detail to change it', onBack: widget.back),
      if (error.isNotEmpty) AppBanner(message: error),
      AppCard(
        marginBottom: 14,
        child: Row(children: [
          _PhotoButton(
            onTap: () => unawaited(changeProfilePhoto(context, user, widget.onUser)),
            child: Container(
              width: 58,
              height: 58,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: palette.mint, shape: BoxShape.circle),
              child: ProfileAvatar(
                version: user.photoVersion,
                fallback: tx(user.firstName.isNotEmpty ? user.firstName.characters.first.toUpperCase() : 'A',
                    color: palette.primary, size: 24, weight: w800),
              ),
            ),
          ),
          gap(14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              tx(name.isEmpty ? 'Student' : name, color: palette.ink, size: 17, weight: w800, lines: 1),
              gap(2),
              tx(user.email, color: palette.muted, size: 13, lines: 1),
              gap(2),
              tx('Email cannot be changed', color: palette.muted, size: 11.5),
            ]),
          ),
        ]),
      ),
      _Section(
        title: context.t('Personal'),
        saved: saved == 'personal',
        children: [
          _DetailRow(icon: Icons.person_outline, label: 'Name', value: name, empty: 'Add your name', onTap: _editName),
          _DetailRow(icon: Icons.call_outlined, label: 'Mobile number', value: user.phone, empty: 'Add mobile number', onTap: _editPhone, divider: true),
        ],
      ),
      _Section(
        title: context.t('Exam goal'),
        saved: saved == 'exam',
        children: [
          _DetailRow(
            icon: Icons.school_outlined,
            label: 'Preparing for',
            value: exam == null ? '' : str(exam['name']),
            empty: exams == null && examsError.isEmpty ? 'Loading…' : 'Choose your exam',
            busy: busy == 'exam',
            onTap: exams == null ? (examsError.isNotEmpty ? _loadExams : null) : _pickExam,
          ),
          if (examsError.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 10), child: tx(examsError, color: palette.danger, size: 12.5)),
        ],
      ),
      _Section(
        title: context.t('Languages'),
        saved: saved == 'language',
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: tx('App language: menus and labels', color: palette.muted, size: 13, weight: w600),
          ),
          Segment(
            options: const ['ta', 'en'],
            labels: const {'ta': 'தமிழ்', 'en': 'English'},
            value: user.appLanguage,
            onChange: (v) => unawaited(_saveNow('language', () => _patch({
                  'preferences': {
                    'carryForward': prefs['carryForward'] ?? true,
                    'notifications': prefs['notifications'] ?? true,
                    'appLanguage': v,
                  },
                }))),
          ),
          tx('Question language: practice and mock tests', color: palette.muted, size: 13, weight: w600),
          Segment(
            options: const ['ta', 'en'],
            labels: const {'ta': 'தமிழ்', 'en': 'English'},
            value: user.language.isEmpty ? 'en' : user.language,
            onChange: (v) => unawaited(_saveNow('language', () => _patch({'language': v}))),
          ),
          gap(4),
        ],
      ),
      _Section(
        title: context.t('Education'),
        saved: saved == 'education',
        children: [
          for (var i = 0; i < education.length; i++)
            _DetailRow(
              icon: Icons.menu_book_outlined,
              label: education[i]['level']!,
              value: [education[i]['institution']!, education[i]['year']!].where((part) => part.isNotEmpty).join(' · '),
              onTap: () => _editEducation(i),
              divider: i > 0,
            ),
          _AddRow(label: 'Add education', divider: education.isNotEmpty, onTap: () => _editEducation()),
        ],
      ),
      _Section(
        title: context.t('Previous attempts'),
        saved: saved == 'attempts',
        hint: attempts.isEmpty ? 'First attempt? Leave this empty.' : null,
        children: [
          for (var i = 0; i < attempts.length; i++)
            _DetailRow(
              icon: Icons.emoji_events_outlined,
              label: attempts[i]['examName']!,
              value: [attempts[i]['year']!, _resultLabel(attempts[i]['result']!)].where((part) => part.isNotEmpty).join(' · '),
              onTap: () => _editAttempt(i),
              divider: i > 0,
            ),
          _AddRow(label: 'Add a previous attempt', divider: attempts.isNotEmpty, onTap: () => _editAttempt()),
        ],
      ),
    ]);
  }
}

String _resultLabel(String result) => result.isEmpty ? '' : '${result[0].toUpperCase()}${result.substring(1)}';

/// A titled card; a green "Saved" tick shows briefly after a change in it.
class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children, this.saved = false, this.hint});
  final String title;
  final List<Widget> children;
  final bool saved;
  final String? hint;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      marginBottom: 12,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 4),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: tx(title, color: palette.primary, weight: w800)),
          AnimatedOpacity(
            opacity: saved ? 1 : 0,
            duration: const Duration(milliseconds: 200),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.check_circle, size: 16, color: palette.good),
              gap(4),
              tx('Saved', color: palette.good, size: 12.5, weight: w700),
            ]),
          ),
        ]),
        if (hint != null) Padding(padding: const EdgeInsets.only(top: 2), child: tx(hint!, color: palette.muted, size: 12.5)),
        gap(4),
        ...children,
      ]),
    );
  }
}

/// One detail: icon, label, current value (or a prompt to add it) and an edit pencil.
class _DetailRow extends StatelessWidget {
  const _DetailRow({
    required this.icon,
    required this.label,
    required this.value,
    required this.onTap,
    this.empty = '',
    this.divider = false,
    this.busy = false,
  });
  final IconData icon;
  final String label;
  final String value;
  final String empty;
  final VoidCallback? onTap;
  final bool divider;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final hasValue = value.trim().isNotEmpty;
    return Tap(
      label: '$label${hasValue ? ', $value' : ''}. Edit',
      onTap: busy ? null : onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(border: divider ? Border(top: BorderSide(color: palette.line)) : null),
        child: Row(children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(color: palette.greenSoft, borderRadius: BorderRadius.circular(12)),
            child: Icon(icon, size: 19, color: palette.dark ? palette.ink : palette.primary),
          ),
          gap(12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              tx(label, color: palette.muted, size: 12.5, weight: w600, lines: 1),
              gap(1),
              tx(hasValue ? value : empty, color: hasValue ? palette.ink : palette.green, weight: w700, lines: 2),
            ]),
          ),
          gap(8),
          busy
              ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: palette.green))
              : Icon(Icons.edit_outlined, size: 19, color: palette.muted),
        ]),
      ),
    );
  }
}

class _AddRow extends StatelessWidget {
  const _AddRow({required this.label, required this.onTap, this.divider = false});
  final String label;
  final VoidCallback onTap;
  final bool divider;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Tap(
      label: label,
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(border: divider ? Border(top: BorderSide(color: palette.line)) : null),
        child: Row(children: [
          Icon(Icons.add_circle_outline, size: 20, color: palette.green),
          gap(8),
          Expanded(child: tx(context.t(label), color: palette.green, weight: w700)),
        ]),
      ),
    );
  }
}

class _FormField {
  const _FormField(this.key, this.label, {this.icon, this.keyboard = FieldKeyboard.text, this.placeholder, this.secure = false});
  final String key;
  final String label;
  final IconData? icon;
  final FieldKeyboard keyboard;
  final String? placeholder;
  final bool secure;
}

/// The small form inside a sheet: its own Save (and Remove for an existing entry). Closes when saved;
/// a problem stays in the sheet, right above the button, where the student is looking.
class _FormSheet extends StatefulWidget {
  const _FormSheet({
    required this.fields,
    required this.initial,
    required this.onSave,
    this.onRemove,
    this.note = '',
    this.saveLabel = 'Save',
    this.saveIcon = Icons.check,
    this.danger = false,
  });
  final List<_FormField> fields;
  final Map<String, String> initial;
  final Future<String?> Function(Map<String, String> values) onSave;
  final Future<String?> Function()? onRemove;

  /// Short line above the fields (what this does, or a warning when [danger]).
  final String note;
  final String saveLabel;
  final IconData saveIcon;
  final bool danger;

  @override
  State<_FormSheet> createState() => _FormSheetState();
}

class _FormSheetState extends State<_FormSheet> with SafeState {
  late final Map<String, String> values = {for (final field in widget.fields) field.key: widget.initial[field.key] ?? ''};
  String problem = '';
  bool busy = false;

  Future<void> _run(Future<String?> Function() action) async {
    if (busy) return;
    setState(() {
      problem = '';
      busy = true;
    });
    final result = await action();
    if (!mounted) return;
    if (result == null) {
      Navigator.of(context).pop();
    } else {
      setState(() {
        problem = result;
        busy = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (widget.note.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: tx(widget.note, color: widget.danger ? palette.danger : palette.muted, size: 13),
        ),
      for (final field in widget.fields)
        Field(
          label: field.label,
          value: values[field.key]!,
          icon: field.icon,
          keyboard: field.keyboard,
          placeholder: field.placeholder,
          secure: field.secure,
          passwordToggle: field.secure,
          onChanged: (v) => setState(() => values[field.key] = v),
        ),
      if (problem.isNotEmpty) AppBanner(message: problem),
      AppButton(
        label: context.t(widget.saveLabel),
        icon: widget.saveIcon,
        tone: widget.danger ? Tone.danger : Tone.primary,
        loading: busy,
        onPress: () => _run(() => widget.onSave(values)),
      ),
      if (widget.onRemove != null)
        AppButton(label: context.t('Remove'), icon: Icons.delete_outline, tone: Tone.ghost, onPress: () => _run(widget.onRemove!)),
    ]);
  }
}

class NotesScreen extends StatefulWidget {
  const NotesScreen({super.key, required this.back});
  final VoidCallback back;

  @override
  State<NotesScreen> createState() => _NotesScreenState();
}

class _NotesScreenState extends State<NotesScreen> with SafeState {
  List<dynamic>? items;
  String body = '';
  String error = '';
  bool saving = false;
  String deleting = '';

  @override
  void initState() {
    super.initState();
    _load().catchError((err) => safe(() => error = errorText(err)));
  }

  Future<void> _load() async {
    final value = await api('/notes');
    safe(() => items = asList(value));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppScreen(children: [
      Header(title: context.t('Notes'), subtitle: 'Private to your account', onBack: widget.back),
      if (error.isNotEmpty) AppBanner(message: error),
      Field(label: 'Write a note', value: body, onChanged: (v) => setState(() => body = v)),
      AppButton(
        label: 'Save note',
        icon: Icons.save_outlined,
        disabled: body.trim().isEmpty,
        loading: saving,
        onPress: () async {
          setState(() => saving = true);
          try {
            await api('/notes', method: 'POST', body: {'body': body});
            safe(() => body = '');
            await _load();
          } catch (err) {
            safe(() => error = errorText(err, 'Could not save note'));
          } finally {
            safe(() => saving = false);
          }
        },
      ),
      gap(8),
      if (items == null && error.isEmpty) const Loading(),
      for (final note in items ?? const [])
        AppCard(
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(child: tx(str(note['body']), color: palette.ink, lineHeight: 20)),
            gap(10),
            IconBtn(
              label: 'Delete',
              icon: Icons.delete_outline,
              tone: Tone.danger,
              loading: deleting == str(note['id']),
              onPress: () async {
                setState(() => deleting = str(note['id']));
                try {
                  await api('/notes/${note['id']}', method: 'DELETE');
                  await _load();
                } catch (err) {
                  safe(() => error = errorText(err));
                } finally {
                  safe(() => deleting = '');
                }
              },
            ),
          ]),
        ),
      if (items != null && items!.isEmpty) const Empty(title: 'No notes yet', body: 'Save revision points and doubts here.'),
    ]);
  }
}

class AchievementsScreen extends StatefulWidget {
  const AchievementsScreen({super.key, required this.user, required this.back});
  final Student user;
  final VoidCallback back;

  @override
  State<AchievementsScreen> createState() => _AchievementsScreenState();
}

class _AchievementsScreenState extends State<AchievementsScreen> with SafeState {
  Map<String, dynamic>? stats;
  List<dynamic> history = [];
  String error = '';

  @override
  void initState() {
    super.initState();
    Future.wait([api('/analytics'), api('/practice/history')]).then((results) {
      safe(() {
        stats = asMap(results[0]);
        history = asList(results[1]);
      });
    }).catchError((err) => safe(() => error = errorText(err)));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final s = stats;
    if (s == null) {
      return AppScreen(children: [
        Header(title: context.t('Achievements'), onBack: widget.back),
        if (error.isNotEmpty) AppBanner(message: error) else const Loading(),
      ]);
    }
    final streak = s['streak'] ?? widget.user.streak;
    final achievements = [
      ('First practice', 'Complete one practice set', history.any((item) => item['status'] == 'completed')),
      ('Five-day learner', 'Reach a 5 day study streak', numOf(streak) >= 5),
      ('Accuracy builder', 'Reach 75% practice accuracy', numOf(s['accuracy']) >= 75),
      (
        'Syllabus explorer',
        'Pass Easy in every syllabus topic',
        numOf(s['topicCount']) > 0 && numOf(s['studiedTopics']) >= numOf(s['topicCount'])
      ),
    ];
    return AppScreen(children: [
      Header(title: context.t('Achievements'), subtitle: 'Personal milestones', onBack: widget.back),
      for (final (title, detail, earned) in achievements)
        AppCard(
          color: earned ? palette.goldSoft : null,
          borderColor: earned ? palette.gold : null,
          child: Row(children: [
            Icon(earned ? Icons.workspace_premium : Icons.workspace_premium_outlined, size: 24, color: earned ? palette.gold : palette.muted),
            gap(12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                tx(title, color: palette.ink, weight: w800),
                tx(detail, color: palette.muted),
              ]),
            ),
            tx(earned ? 'Earned' : 'Locked', color: earned ? palette.gold : palette.muted, weight: w700),
          ]),
        ),
    ]);
  }
}

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({
    super.key,
    required this.user,
    required this.onUser,
    required this.back,
    required this.go,
    required this.onSignedOut,
  });
  final Student user;
  final ValueChanged<Student> onUser;
  final VoidCallback back;
  final Go go;

  /// Called after the account is deleted (returns to sign-in).
  final Future<void> Function() onSignedOut;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

/// General app preferences. What the AI Tutor remembers has its own screen ([AiMemoryScreen]).
class _SettingsScreenState extends State<SettingsScreen> with SafeState {
  String message = '';
  String error = '';

  Future<void> save(Map<String, dynamic> patch) async {
    setState(() {
      error = '';
      message = '';
    });
    try {
      widget.onUser(Student.fromJson(await api('/profile', method: 'PATCH', body: patch)));
      safe(() => message = 'Saved');
    } catch (err) {
      safe(() => error = errorText(err, 'Could not save'));
    }
  }

  void _changePassword() {
    setState(() {
      error = '';
      message = '';
    });
    unawaited(showSheet(
      context,
      title: context.t('Change password'),
      builder: (_) => _FormSheet(
        note: 'You stay signed in on this phone. Other devices will be signed out.',
        fields: const [
          _FormField('current', 'Current password', icon: Icons.lock_outline, secure: true),
          _FormField('next', 'New password', icon: Icons.lock_reset, secure: true, placeholder: '8+ characters, a letter and a number'),
          _FormField('repeat', 'Type the new password again', icon: Icons.lock_reset, secure: true),
        ],
        initial: const {},
        saveLabel: 'Change password',
        onSave: (v) async {
          if (v['current']!.isEmpty) return 'Enter your current password.';
          final problem = newPasswordProblem(v['current']!, v['next']!, v['repeat']!);
          if (problem != null) return problem;
          try {
            await changePassword(v['current']!, v['next']!);
            safe(() => message = 'Password changed. Other devices are signed out.');
            return null;
          } catch (err) {
            return errorText(err, 'Could not change the password. Try again.');
          }
        },
      ),
    ));
  }

  void _deleteAccount() {
    setState(() {
      error = '';
      message = '';
    });
    unawaited(showSheet(
      context,
      title: context.t('Delete account'),
      builder: (_) => _FormSheet(
        danger: true,
        note: 'This removes your account, practice history, mock results, notes, bookmarks, study plan and '
            'AI Tutor memory. It cannot be undone.',
        fields: const [_FormField('password', 'Enter your password to confirm', icon: Icons.lock_outline, secure: true)],
        initial: const {},
        saveLabel: 'Delete my account',
        saveIcon: Icons.delete_forever_outlined,
        onSave: (v) async {
          if (v['password']!.isEmpty) return 'Enter your password to confirm.';
          try {
            await deleteAccount(v['password']!);
          } catch (err) {
            return errorText(err, 'Could not delete the account. Try again.');
          }
          // The sheet closes itself; then leave for sign-in.
          scheduleMicrotask(() => unawaited(widget.onSignedOut()));
          return null;
        },
      ),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final prefs = widget.user.preferences;
    return AppScreen(children: [
      Header(title: context.t('Settings'), subtitle: 'App preferences', onBack: widget.back),
      if (error.isNotEmpty) AppBanner(message: error),
      if (message.isNotEmpty) AppBanner(tone: BannerTone.success, message: message),
      AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
        child: Column(children: [
          SwitchRow(
            icon: Icons.dark_mode_outlined,
            title: 'Dark theme',
            value: palette.dark,
            divider: false,
            onChanged: (_) => context.app.toggleTheme(),
          ),
          SwitchRow(
            icon: Icons.notifications_none,
            title: context.t('Notifications'),
            subtitle: 'Exam and support updates under the bell on Home',
            value: prefs['notifications'] == true,
            onChanged: (on) => save({'preferences': {...prefs, 'notifications': on}}),
          ),
          SwitchRow(
            icon: Icons.event_repeat,
            title: 'Carry unfinished tasks',
            subtitle: 'Move unfinished plan tasks to today',
            value: prefs['carryForward'] == true,
            onChanged: (on) => save({'preferences': {...prefs, 'carryForward': on}}),
          ),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.only(top: 4, bottom: 8),
        child: tx('Account', color: palette.primary, weight: w800),
      ),
      AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
        child: Column(children: [
          _SettingsLink(
            icon: Icons.lock_outline,
            title: 'Change password',
            subtitle: 'Other devices will be signed out',
            onTap: _changePassword,
          ),
          _SettingsLink(
            icon: Icons.delete_outline,
            title: 'Delete account',
            subtitle: 'Remove your account and all your data',
            danger: true,
            divider: true,
            onTap: _deleteAccount,
          ),
        ]),
      ),
      AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.only(top: 12, bottom: 2),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              tx('Privacy and data', color: palette.ink, weight: w800),
              gap(4),
              tx("Practice, mocks and tutor memory stay on your account. Other students' scores are not shown.", color: palette.muted),
            ]),
          ),
          _SettingsLink(
            icon: Icons.privacy_tip_outlined,
            title: 'Privacy policy',
            subtitle: 'What we collect and how it is used',
            divider: true,
            onTap: () => unawaited(launchUrl(Uri.parse('$siteBase/privacy'), mode: LaunchMode.externalApplication).catchError((_) => false)),
          ),
        ]),
      ),
      AppCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          tx('About ArivuVazhi', color: palette.ink, weight: w800),
          gap(4),
          tx('Government exam preparation. Release 1 is free.', color: palette.muted),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: tx(
          'Name, phone, education and exam goal are under Edit profile. What the AI Tutor remembers is under Profile, AI learning memory.',
          color: palette.muted,
        ),
      ),
    ]);
  }
}

/// A tappable row in Settings (icon, title, short line, chevron); red when [danger].
class _SettingsLink extends StatelessWidget {
  const _SettingsLink({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.danger = false,
    this.divider = false,
  });
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final bool danger;
  final bool divider;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final color = danger ? palette.danger : (palette.dark ? palette.ink : palette.primary);
    return Tap(
      label: title,
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 11),
        decoration: BoxDecoration(border: divider ? Border(top: BorderSide(color: palette.line)) : null),
        child: Row(children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: danger ? palette.dangerSoft : palette.greenSoft, borderRadius: BorderRadius.circular(12)),
            child: Icon(icon, size: 21, color: color),
          ),
          gap(14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              tx(context.t(title), color: danger ? palette.danger : palette.ink, weight: w700),
              tx(subtitle, color: palette.muted, size: 12.5, lines: 2),
            ]),
          ),
          Icon(Icons.chevron_right, size: 22, color: palette.muted),
        ]),
      ),
    );
  }
}

class AiMemoryScreen extends StatefulWidget {
  const AiMemoryScreen({super.key, required this.user, required this.onUser, required this.back});
  final Student user;
  final ValueChanged<Student> onUser;
  final VoidCallback back;

  @override
  State<AiMemoryScreen> createState() => _AiMemoryScreenState();
}

/// What the AI Tutor remembers about the student: view, correct, remove, reset, switch off.
class _AiMemoryScreenState extends State<AiMemoryScreen> with SafeState {
  Map<String, dynamic>? memory;
  String message = '';
  String error = '';
  bool busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() {
    setState(() => error = '');
    api('/tutor/memory')
        .then((v) => safe(() => memory = asMap(v)))
        .catchError((err) => safe(() => error = errorText(err, 'Could not load memory')));
  }

  /// One change at a time, so a second tap cannot send the same request twice.
  Future<void> _run(Future<void> Function() action, String done) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = '';
      message = '';
    });
    try {
      await action();
      safe(() => message = done);
    } catch (err) {
      safe(() => error = errorText(err));
    } finally {
      safe(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final items = asList(memory?['items']);
    final enabled = widget.user.aiMemoryEnabled;
    return AppScreen(children: [
      Header(title: context.t('AI learning memory'), subtitle: 'What the AI Tutor remembers', onBack: widget.back),
      if (error.isNotEmpty) AppBanner(message: error),
      if (message.isNotEmpty) AppBanner(tone: BannerTone.success, message: message),
      AppCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          tx('How it helps', color: palette.ink, weight: w800),
          gap(4),
          tx(
            'The tutor notes the topics you find difficult and how you like explanations, so its next answers fit you better. '
            'Only you can see these notes. Correct them, remove one, or switch memory off at any time.',
            color: palette.muted,
            lineHeight: 20,
          ),
        ]),
      ),
      AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
        child: SwitchRow(
          icon: Icons.auto_awesome_outlined,
          title: 'Learning memory',
          subtitle: enabled ? 'On: the tutor uses these notes' : 'Off: the tutor does not use or add notes',
          value: enabled,
          divider: false,
          onChanged: (on) => _run(() async {
            widget.onUser(Student.fromJson(await api('/profile', method: 'PATCH', body: {'aiMemoryEnabled': on})));
            final next = await api('/tutor/memory', method: 'PATCH', body: {'enabled': on});
            safe(() => memory = asMap(next));
          }, on ? 'Learning memory is on' : 'Learning memory is off'),
        ),
      ),
      if (memory == null && error.isEmpty) const Loading(rows: 2),
      if (memory == null && error.isNotEmpty) AppButton(label: 'Try again', icon: Icons.refresh, tone: Tone.ghost, onPress: _load),
      if (memory != null && items.isEmpty)
        const Empty(title: 'Nothing remembered yet', body: 'Chat with the AI Tutor. Notes about your learning will appear here.'),
      for (final item in items)
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: Field(
              key: ValueKey('memory-${item['id']}'),
              label: 'Memory note',
              value: str(item['text']),
              onChanged: (text) => setState(() {
                memory = {
                  ...memory!,
                  'items': items.map((row) => row['id'] == item['id'] ? {...asMap(row), 'text': text} : row).toList(),
                };
              }),
            ),
          ),
          gap(8),
          Padding(
            padding: const EdgeInsets.only(top: 26),
            child: IconBtn(
              label: 'Remove note',
              icon: Icons.delete_outline,
              disabled: busy,
              onPress: () => _run(() async {
                await api('/tutor/memory/${item['id']}', method: 'DELETE');
                safe(() => memory = {...memory!, 'items': items.where((row) => row['id'] != item['id']).toList()});
              }, 'Note removed'),
            ),
          ),
        ]),
      if (items.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Pair([
            AppButton(
              label: 'Save corrections',
              icon: Icons.save_outlined,
              tone: Tone.ghost,
              disabled: busy,
              onPress: () => _run(() async {
                final next = await api('/tutor/memory', method: 'PATCH', body: {
                  'items': items
                      .where((item) => str(item['text']).trim().isNotEmpty)
                      .map((item) => {'id': item['id'], 'text': item['text']})
                      .toList(),
                });
                safe(() => memory = asMap(next));
              }, 'Corrections saved'),
            ),
            AppButton(
              label: 'Reset all',
              icon: Icons.refresh,
              tone: Tone.danger,
              disabled: busy,
              onPress: () => unawaited(showConfirm(
                context,
                title: 'Reset AI memory?',
                body: 'All notes the tutor saved about your learning will be deleted. This cannot be undone.',
                confirm: 'Reset',
                cancel: 'Keep',
                danger: true,
                onConfirm: () => _run(() async {
                  await api('/tutor/memory/reset', method: 'POST');
                  safe(() => memory = {...?memory, 'items': <dynamic>[]});
                }, 'Memory cleared'),
              )),
            ),
          ]),
        ),
    ]);
  }
}

class SupportScreen extends StatefulWidget {
  const SupportScreen({super.key, required this.back});
  final VoidCallback back;

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> with SafeState {
  List<dynamic>? tickets;
  List<dynamic>? feedback;
  String subject = '', body = '', feedbackMsg = '', reply = '', openId = '', error = '', message = '';
  String feedbackCategory = 'new_feature';

  @override
  void initState() {
    super.initState();
    _load().catchError((err) => safe(() => error = errorText(err)));
  }

  Future<void> _load() async {
    final t = await api('/support/tickets');
    safe(() => tickets = asList(t));
    final f = await api('/feedback');
    safe(() => feedback = asList(f));
  }

  /// Runs a support action and shows its error in the banner.
  Future<void> _run(Future<void> Function() action) async {
    setState(() => error = '');
    try {
      await action();
    } catch (err) {
      safe(() => error = errorText(err));
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    const categories = [('new_feature', 'New feature'), ('app_update', 'App update'), ('bug', 'Bug'), ('general', 'General')];
    return AppScreen(children: [
      Header(title: context.t('Help and support'), onBack: widget.back),
      if (error.isNotEmpty) AppBanner(message: error),
      if (message.isNotEmpty) AppBanner(tone: BannerTone.success, message: message),
      Padding(padding: const EdgeInsets.only(bottom: 8), child: tx('App feedback', color: palette.primary, weight: w800)),
      Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: tx('Share ideas, app problems or anything else. Every message helps us make ArivuVazhi better.', color: palette.muted, size: 13),
      ),
      Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: GridRows(columns: 2, spacing: 8, runSpacing: 0, children: [
          for (final (value, label) in categories)
            AppButton(
              label: label,
              tone: feedbackCategory == value ? Tone.primary : Tone.ghost,
              onPress: () => setState(() => feedbackCategory = value),
            ),
        ]),
      ),
      Field(label: 'Your feedback', value: feedbackMsg, onChanged: (v) => setState(() => feedbackMsg = v)),
      AppButton(
        label: 'Send feedback',
        icon: Icons.favorite_border,
        onPress: () => _run(() async {
          if (feedbackMsg.trim().length < 5) {
            safe(() => error = 'Feedback needs at least 5 characters.');
            return;
          }
          await api('/feedback', method: 'POST', body: {'category': feedbackCategory, 'message': feedbackMsg.trim()});
          safe(() {
            feedbackMsg = '';
            message = 'Feedback sent — thanks';
          });
          await _load();
        }),
      ),
      gap(8),
      for (final item in (feedback ?? const []).take(3))
        AppCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            tx('${item['category']} · ${item['status']}', color: palette.ink, weight: w700),
            tx(str(item['message']), color: palette.muted),
          ]),
        ),
      Padding(padding: const EdgeInsets.only(top: 16, bottom: 8), child: tx('Support ticket', color: palette.primary, weight: w800)),
      Field(label: 'Subject', value: subject, onChanged: (v) => setState(() => subject = v)),
      Field(label: 'Message', value: body, onChanged: (v) => setState(() => body = v)),
      AppButton(
        label: 'Send ticket',
        icon: Icons.send,
        onPress: () => _run(() async {
          if (subject.trim().length < 3 || body.trim().length < 3) {
            safe(() => error = 'Subject and message need at least 3 characters.');
            return;
          }
          await api('/support/tickets', method: 'POST', body: {'subject': subject, 'body': body, 'category': 'general'});
          safe(() {
            subject = '';
            body = '';
            message = 'Ticket sent';
          });
          await _load();
        }),
      ),
      gap(8),
      if (tickets == null && error.isEmpty) const Loading(),
      for (final ticket in tickets ?? const [])
        AppCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  tx(str(ticket['subject']), color: palette.ink, weight: w700),
                  tx('${ticket['status']} · ${ticket['body']}', color: palette.muted),
                ]),
              ),
              gap(10),
              IconBtn(
                label: openId == str(ticket['id']) ? 'Hide reply' : 'Reply',
                icon: openId == str(ticket['id']) ? Icons.expand_less : Icons.chat_bubble_outline,
                onPress: () => setState(() => openId = openId == str(ticket['id']) ? '' : str(ticket['id'])),
              ),
            ]),
            if (openId == str(ticket['id'])) ...[
              gap(8),
              Field(label: 'Reply', value: reply, onChanged: (v) => setState(() => reply = v)),
              AppButton(
                label: 'Send reply',
                icon: Icons.send,
                onPress: () => _run(() async {
                  await api('/support/tickets/${ticket['id']}/reply', method: 'POST', body: {'body': reply});
                  safe(() {
                    reply = '';
                    message = 'Reply sent';
                  });
                  await _load();
                }),
              ),
            ],
          ]),
        ),
      if (tickets != null && tickets!.isEmpty)
        const Empty(title: 'No tickets', body: 'Write to us if something in practice, mocks or the tutor looks wrong.'),
    ]);
  }
}
