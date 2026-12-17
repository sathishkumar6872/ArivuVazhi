import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

/// Backend base URL. Override for local dev:
/// `flutter run --dart-define=API_URL=http://10.0.2.2:4000/api/v1`
const String apiBase = String.fromEnvironment(
  'API_URL',
  defaultValue: 'https://arivu-backend-wzjh.onrender.com/api/v1',
);

/// The server's public pages (privacy policy, account deletion) live at the site root.
final String siteBase = apiBase.replaceFirst(RegExp(r'/api/v1/?$'), '');

const _accessKey = 'av_m_access';
const _refreshKey = 'av_m_refresh';
const _offlineQueueKey = 'av_m_offline_queue';
const _installIdKey = 'av_m_install_id';
const _installSecretKey = 'av_m_install_secret';

/// This build's encrypted release token (set by `--dart-define-from-file=.release/release.json`).
/// Not a secret key: only the backend can read it. Empty in local dev builds.
const String releaseToken = String.fromEnvironment('RELEASE_TOKEN');
const String releaseIdentityName = String.fromEnvironment('RELEASE_IDENTITY');

// ---------------------------------------------------------------- storage

const _secure = FlutterSecureStorage();
final Map<String, String> _memory = {};

/// Secure storage on Android/iOS, SharedPreferences on web, memory as last fallback.
Future<String?> storageGet(String key) async {
  try {
    if (kIsWeb) return (await SharedPreferences.getInstance()).getString(key);
    return await _secure.read(key: key);
  } catch (_) {
    return _memory[key];
  }
}

Future<void> storageSet(String key, String value) async {
  try {
    if (kIsWeb) {
      await (await SharedPreferences.getInstance()).setString(key, value);
    } else {
      await _secure.write(key: key, value: value);
    }
  } catch (_) {
    _memory[key] = value;
  }
}

Future<void> storageDelete(String key) async {
  _memory.remove(key);
  try {
    if (kIsWeb) {
      await (await SharedPreferences.getInstance()).remove(key);
    } else {
      await _secure.delete(key: key);
    }
  } catch (_) {}
}

Future<void> storageClearSession() async {
  await storageDelete(_accessKey);
  await storageDelete(_refreshKey);
}

// ---------------------------------------------------------------- student

class Student {
  Student(this.raw);
  factory Student.fromJson(dynamic json) => Student(Map<String, dynamic>.from(json as Map));

  final Map<String, dynamic> raw;

  String get id => '${raw['id'] ?? ''}';
  String get email => '${raw['email'] ?? ''}';
  String get role => '${raw['role'] ?? ''}';
  String get firstName => '${raw['firstName'] ?? ''}';
  String get lastName => '${raw['lastName'] ?? ''}';
  String get phone => '${raw['phone'] ?? ''}';
  String get language => raw['language'] == 'ta' ? 'ta' : (raw['language'] == 'en' ? 'en' : '');
  bool get onboardingComplete => raw['onboardingComplete'] == true;
  List<dynamic> get education => raw['education'] is List ? raw['education'] as List : const [];
  List<dynamic> get examHistory => raw['examHistory'] is List ? raw['examHistory'] as List : const [];
  Map<String, dynamic> get preferences =>
      raw['preferences'] is Map ? Map<String, dynamic>.from(raw['preferences'] as Map) : <String, dynamic>{};
  bool get aiMemoryEnabled => raw['aiMemoryEnabled'] == true;
  String get primaryExamId => '${raw['primaryExamId'] ?? ''}';
  List<String> get examIds => raw['examIds'] is List ? (raw['examIds'] as List).map((e) => '$e').toList() : const [];
  int get streak => raw['streak'] is num ? (raw['streak'] as num).toInt() : 0;

  /// Changes on every photo upload; empty when the student has no profile photo.
  String get photoVersion => '${raw['photoVersion'] ?? ''}';

  /// App UI language: preferences.appLanguage, else exam language, else English.
  String get appLanguage {
    final pref = preferences['appLanguage'];
    if (pref == 'ta' || pref == 'en') return pref as String;
    return language == 'ta' ? 'ta' : 'en';
  }

  Student merge(Student other) => Student({...raw, ...other.raw});
}

// ---------------------------------------------------------------- errors

class ApiError implements Exception {
  ApiError(this.message, {this.offline = false, this.code = '', this.status = 0});
  final String message;
  final bool offline;
  final String code;
  final int status;
  @override
  String toString() => message;
}

String errorText(Object error, [String fallback = 'Something went wrong']) {
  if (error is ApiError) return error.message;
  final text = error.toString();
  return text.isEmpty ? fallback : text;
}

// ---------------------------------------------------------------- offline queue

Future<Map<String, dynamic>> _readQueue() async {
  final prefs = await SharedPreferences.getInstance();
  final raw = prefs.getString(_offlineQueueKey);
  final empty = <String, dynamic>{'practiceAnswers': <dynamic>[], 'completeSessionIds': <dynamic>[]};
  if (raw == null) return empty;
  try {
    final parsed = Map<String, dynamic>.from(jsonDecode(raw) as Map);
    parsed['practiceAnswers'] ??= <dynamic>[];
    parsed['completeSessionIds'] ??= <dynamic>[];
    return parsed;
  } catch (_) {
    return empty;
  }
}

Future<void> _writeQueue(Map<String, dynamic> queue) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString(_offlineQueueKey, jsonEncode(queue));
}

final _answerPath = RegExp(r'^/practice/sessions/([^/]+)/answers$');
final _completePath = RegExp(r'^/practice/sessions/([^/]+)/complete$');

/// Practice answers / completions made offline are queued and synced later.
Future<Map<String, dynamic>?> _queueOfflineRequest(String path, Object? body) async {
  final answer = _answerPath.firstMatch(path);
  final complete = _completePath.firstMatch(path);
  if (answer == null && complete == null) return null;
  final queue = await _readQueue();
  if (answer != null) {
    final data = body is Map ? body : <String, dynamic>{};
    final answers = List<dynamic>.from(queue['practiceAnswers'] as List)
      ..removeWhere((item) => item['questionId'] == data['questionId']);
    answers.add({'sessionId': answer.group(1), 'questionId': data['questionId'], 'selectedKey': data['selectedKey']});
    queue['practiceAnswers'] = answers;
    await _writeQueue(queue);
    return {'pendingOffline': true, 'selectedKey': data['selectedKey']};
  }
  final ids = List<dynamic>.from(queue['completeSessionIds'] as List);
  if (!ids.contains(complete!.group(1))) ids.add(complete.group(1));
  queue['completeSessionIds'] = ids;
  await _writeQueue(queue);
  return {'pendingOffline': true};
}

String _randomKey() {
  final random = Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  return 'mobile-${bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join()}';
}

Future<dynamic>? _syncInFlight;

Future<dynamic> syncOfflineQueue() {
  _syncInFlight ??= _runSync().whenComplete(() => _syncInFlight = null);
  return _syncInFlight!;
}

Future<dynamic> _runSync() async {
  final queue = await _readQueue();
  if (queue['syncKey'] == null || queue['syncBatch'] == null) {
    final answers = queue['practiceAnswers'] as List;
    final completes = queue['completeSessionIds'] as List;
    if (answers.isEmpty && completes.isEmpty) return {'applied': 0, 'completed': 0};
    queue['syncKey'] = _randomKey();
    // Server accepts at most 100 answers / 20 completions per sync; the rest go next round.
    queue['syncBatch'] = {
      'practiceAnswers': answers.take(100).toList(),
      'completeSessionIds': completes.take(20).toList(),
    };
    await _writeQueue(queue);
  }
  final token = await storageGet(_accessKey);
  if (token == null || token.isEmpty) return null;
  final batch = Map<String, dynamic>.from(queue['syncBatch'] as Map);
  final response = await http.post(
    Uri.parse('$apiBase/sync'),
    headers: {'Authorization': 'Bearer $token', 'Content-Type': 'application/json', ...await _installationHeader()},
    body: jsonEncode({
      'practiceAnswers': batch['practiceAnswers'],
      'completeSessionIds': batch['completeSessionIds'],
      'idempotencyKey': queue['syncKey'],
    }),
  );
  if (response.statusCode < 200 || response.statusCode >= 300) return null;
  final payload = jsonDecode(response.body);
  // Remove only what was sent; anything queued while the request was in flight stays.
  final latest = await _readQueue();
  final sentAnswers = batch['practiceAnswers'] as List;
  final sentCompletes = batch['completeSessionIds'] as List;
  final remainingAnswers = (latest['practiceAnswers'] as List)
      .where((item) => !sentAnswers.any((sent) =>
          sent['sessionId'] == item['sessionId'] &&
          sent['questionId'] == item['questionId'] &&
          sent['selectedKey'] == item['selectedKey']))
      .toList();
  final remainingCompletes =
      (latest['completeSessionIds'] as List).where((id) => !sentCompletes.contains(id)).toList();
  final prefs = await SharedPreferences.getInstance();
  if (remainingAnswers.isEmpty && remainingCompletes.isEmpty) {
    await prefs.remove(_offlineQueueKey);
  } else {
    await _writeQueue({'practiceAnswers': remainingAnswers, 'completeSessionIds': remainingCompletes});
  }
  return payload is Map ? payload['data'] : null;
}

// ---------------------------------------------------------------- app activation

/// Set when the backend says this build may no longer be used (shows the update screen).
/// Value: {code, message, minBuild, updateUrl}.
final ValueNotifier<Map<String, dynamic>?> updateRequired = ValueNotifier(null);

enum ActivationState { ok, skipped, updateRequired, failed, offline }

class ActivationResult {
  const ActivationResult(this.state, [this.message = '']);
  final ActivationState state;
  final String message;
}

Future<Map<String, String>> _installationHeader() async {
  final id = await storageGet(_installIdKey);
  final secret = await storageGet(_installSecretKey);
  if (id == null || id.isEmpty || secret == null || secret.isEmpty) return {};
  return {'X-App-Installation': '$id.$secret'};
}

Future<void> _forgetInstallation() async {
  await storageDelete(_installIdKey);
  await storageDelete(_installSecretKey);
}

/// On launch: proves this build to the backend and registers this install.
/// Activation alone grants nothing; the student still logs in as before.
Future<ActivationResult> activateApp() async {
  if (releaseToken.isEmpty) return const ActivationResult(ActivationState.skipped);
  final id = await storageGet(_installIdKey);
  final secret = await storageGet(_installSecretKey);
  http.Response response;
  try {
    response = await http
        .post(
          Uri.parse('$apiBase/app/activate'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({
            'releaseToken': releaseToken,
            'platform': defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android',
            if (id != null && id.isNotEmpty) 'installationId': id,
            if (secret != null && secret.isNotEmpty) 'installationSecret': secret,
          }),
        )
        .timeout(const Duration(seconds: 45));
  } catch (_) {
    // Offline: an install that activated before keeps working (offline practice, sync later).
    if (id != null && id.isNotEmpty) return const ActivationResult(ActivationState.offline);
    return const ActivationResult(ActivationState.failed, 'No connection. Connect to the internet to set up the app.');
  }
  dynamic payload;
  try {
    payload = jsonDecode(utf8.decode(response.bodyBytes));
  } catch (_) {
    payload = <String, dynamic>{};
  }
  if (response.statusCode >= 200 && response.statusCode < 300) {
    final data = Map<String, dynamic>.from((payload as Map)['data'] as Map);
    await storageSet(_installIdKey, '${data['installationId']}');
    if (data['installationSecret'] != null) await storageSet(_installSecretKey, '${data['installationSecret']}');
    return const ActivationResult(ActivationState.ok);
  }
  final error = payload is Map && payload['error'] is Map ? Map<String, dynamic>.from(payload['error'] as Map) : <String, dynamic>{};
  if (response.statusCode == 426) {
    updateRequired.value = error;
    return ActivationResult(ActivationState.updateRequired, '${error['message'] ?? ''}');
  }
  // Backend without activation yet (older deploy, or keys not configured): carry on as before.
  if (response.statusCode == 404 || error['code'] == 'RELEASE_KEYS_NOT_CONFIGURED') {
    return const ActivationResult(ActivationState.skipped);
  }
  if (response.statusCode >= 500 || response.statusCode == 429) {
    // Server trouble or rate limit: let an already activated install carry on.
    if (id != null && id.isNotEmpty) return const ActivationResult(ActivationState.offline);
  }
  return ActivationResult(ActivationState.failed, '${error['message'] ?? 'This app could not be verified.'}');
}

/// Handles release / session answers that apply to every request.
Future<void> _checkReleaseResponse(int status, dynamic payload) async {
  if (payload is! Map || payload['error'] is! Map) return;
  final error = Map<String, dynamic>.from(payload['error'] as Map);
  final code = '${error['code'] ?? ''}';
  if (status == 426 && (code == 'APP_UPDATE_REQUIRED' || code == 'APP_RELEASE_REVOKED')) {
    updateRequired.value = error;
  } else if (code == 'APP_ACTIVATION_REQUIRED' || code == 'SESSION_REVOKED') {
    // This install was signed out or is unknown: activate again on next launch.
    await _forgetInstallation();
  }
}

// ---------------------------------------------------------------- session

/// Result of trying to renew the session with the refresh token.
enum RefreshOutcome { renewed, refused, failed }

/// Bumped when the server refuses this session and it cannot be renewed (signed out
/// elsewhere, too many devices, or 30 days unused). The app then returns to sign-in.
final ValueNotifier<int> sessionExpired = ValueNotifier(0);

/// Only a server "no" (401, or no refresh token saved) ends the session; a network
/// problem or server error keeps it, so a weak connection never signs the student out.
RefreshOutcome refreshOutcomeFor(int? status) {
  if (status == null) return RefreshOutcome.failed;
  if (status >= 200 && status < 300) return RefreshOutcome.renewed;
  return status == 401 ? RefreshOutcome.refused : RefreshOutcome.failed;
}

Future<RefreshOutcome>? _refreshInFlight;

/// Single-flight: concurrent 401s share one refresh so the rotating token is only used once.
Future<RefreshOutcome> _refreshSession() {
  _refreshInFlight ??= () async {
    try {
      final refresh = await storageGet(_refreshKey);
      if (refresh == null || refresh.isEmpty) return RefreshOutcome.refused;
      final response = await http.post(
        Uri.parse('$apiBase/auth/refresh'),
        headers: {'Content-Type': 'application/json', ...await _installationHeader()},
        body: jsonEncode({'refreshToken': refresh}),
      );
      final outcome = refreshOutcomeFor(response.statusCode);
      if (outcome != RefreshOutcome.renewed) {
        try {
          await _checkReleaseResponse(response.statusCode, jsonDecode(response.body));
        } catch (_) {}
        return outcome;
      }
      final data = (jsonDecode(response.body) as Map)['data'] as Map;
      await storageSet(_accessKey, '${data['accessToken']}');
      await storageSet(_refreshKey, '${data['refreshToken']}');
      return RefreshOutcome.renewed;
    } catch (_) {
      return refreshOutcomeFor(null);
    }
  }()
      .whenComplete(() => _refreshInFlight = null);
  return _refreshInFlight!;
}

/// Changes the password. This device stays signed in; the server signs out every other device.
Future<void> changePassword(String current, String next) async {
  final refresh = await storageGet(_refreshKey);
  await api('/account/password', method: 'POST', body: {
    'currentPassword': current,
    'newPassword': next,
    if (refresh != null && refresh.isNotEmpty) 'refreshToken': refresh,
  });
}

/// Deletes the account and all its data on the server, then forgets the session here.
Future<void> deleteAccount(String password) async {
  await api('/account', method: 'DELETE', body: {'password': password, 'confirm': 'DELETE'});
  await storageClearSession();
}

/// Largest photo the server accepts (it checks the same limit).
const profilePhotoMaxBytes = 300 * 1024;

/// Profile photos already loaded this session, by photo version.
final Map<String, Uint8List> _photoCache = {};

/// The signed-in student's profile photo, or null when there is none or it could not load.
Future<Uint8List?> profilePhoto(String version) async {
  if (version.isEmpty) return null;
  final cached = _photoCache[version];
  if (cached != null) return cached;
  Future<http.Response> fetch() async {
    final headers = <String, String>{};
    final token = await storageGet(_accessKey);
    if (token != null && token.isNotEmpty) headers['Authorization'] = 'Bearer $token';
    headers.addAll(await _installationHeader());
    return http.get(Uri.parse('$apiBase/profile/photo?v=${Uri.encodeQueryComponent(version)}'), headers: headers);
  }

  try {
    var response = await fetch();
    if (response.statusCode == 401 && await _refreshSession() == RefreshOutcome.renewed) response = await fetch();
    if (response.statusCode != 200 || response.bodyBytes.isEmpty) return null;
    return _photoCache[version] = response.bodyBytes;
  } catch (_) {
    return null;
  }
}

/// Uploads a new profile photo (already resized by the picker) and returns the updated student.
Future<Student> uploadProfilePhoto(Uint8List bytes) async {
  if (bytes.length > profilePhotoMaxBytes) throw ApiError('This photo is too large. Choose a smaller one.');
  final student = Student.fromJson(await api('/profile/photo', method: 'PUT', body: {'data': base64Encode(bytes)}));
  if (student.photoVersion.isNotEmpty) _photoCache[student.photoVersion] = bytes;
  return student;
}

/// Removes the profile photo and returns the updated student.
Future<Student> removeProfilePhoto() async => Student.fromJson(await api('/profile/photo', method: 'DELETE'));

/// Problem with a new password (same rule as the server), or null when it is fine.
String? newPasswordProblem(String current, String next, String repeat) {
  if (next.length < 8) return 'Use at least 8 characters.';
  if (!RegExp(r'[A-Za-z]').hasMatch(next)) return 'Add at least one letter.';
  if (!RegExp(r'[0-9]').hasMatch(next)) return 'Add at least one number.';
  if (next == current) return 'The new password must be different from the current one.';
  if (next != repeat) return 'The two new passwords do not match.';
  return null;
}

Future<void> logoutSession() async {
  final refreshToken = await storageGet(_refreshKey);
  if (refreshToken != null && refreshToken.isNotEmpty) {
    try {
      await http.post(
        Uri.parse('$apiBase/auth/logout'),
        headers: {'Content-Type': 'application/json', ...await _installationHeader()},
        body: jsonEncode({'refreshToken': refreshToken}),
      );
    } catch (_) {}
  }
  await storageClearSession();
}

Future<bool> hasSession() async {
  final token = await storageGet(_accessKey);
  return token != null && token.isNotEmpty;
}

/// Calls the backend and returns `payload.data`. Throws [ApiError] on failure.
Future<dynamic> api(String path, {String method = 'GET', Object? body, bool retry = true}) async {
  final headers = <String, String>{};
  if (body != null) headers['Content-Type'] = 'application/json';
  final token = await storageGet(_accessKey);
  if (token != null && token.isNotEmpty) headers['Authorization'] = 'Bearer $token';
  headers.addAll(await _installationHeader());
  final request = http.Request(method, Uri.parse('$apiBase$path'))..headers.addAll(headers);
  if (body != null) request.body = jsonEncode(body);

  http.Response response;
  try {
    response = await http.Response.fromStream(await request.send());
  } catch (_) {
    final queued = await _queueOfflineRequest(path, body);
    if (queued != null) return queued;
    throw ApiError('No connection. Check your network and try again.', offline: true);
  }
  if (response.statusCode == 401 && retry && !path.startsWith('/auth/') && token != null && token.isNotEmpty) {
    final outcome = await _refreshSession();
    if (outcome == RefreshOutcome.renewed) return api(path, method: method, body: body, retry: false);
    if (outcome == RefreshOutcome.refused) {
      await storageClearSession();
      sessionExpired.value++;
    }
  }
  dynamic payload;
  try {
    payload = jsonDecode(utf8.decode(response.bodyBytes));
  } catch (_) {
    payload = <String, dynamic>{};
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    await _checkReleaseResponse(response.statusCode, payload);
    final message = payload is Map && payload['error'] is Map ? payload['error']['message'] : null;
    final code = payload is Map && payload['error'] is Map ? '${payload['error']['code'] ?? ''}' : '';
    throw ApiError(
      message is String && message.isNotEmpty ? message : 'Request failed',
      code: code,
      status: response.statusCode,
    );
  }
  return payload is Map ? payload['data'] : null;
}

Future<Student> saveSession(dynamic data) async {
  final user = Student.fromJson(data['user']);
  if (user.role != 'student') throw ApiError('Use a student account in this app');
  await storageSet(_accessKey, '${data['accessToken']}');
  await storageSet(_refreshKey, '${data['refreshToken']}');
  return user;
}

// ---------------------------------------------------------------- dates (Asia/Kolkata)

DateTime _istNow() => DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));

String _ymd(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

String todayKey() => _ymd(_istNow());

int istHour() => _istNow().hour;

String shiftDay(String day, int delta) {
  final parts = day.split('-').map(int.parse).toList();
  return _ymd(DateTime.utc(parts[0], parts[1], parts[2] + delta));
}

// ---------------------------------------------------------------- json helpers

List<dynamic> asList(dynamic value) => value is List ? value : const [];
Map<String, dynamic> asMap(dynamic value) =>
    value is Map ? Map<String, dynamic>.from(value) : <String, dynamic>{};
String str(dynamic value) => value == null ? '' : '$value';
num numOf(dynamic value) => value is num ? value : (num.tryParse('$value') ?? 0);
int intOf(dynamic value) => numOf(value).round();
