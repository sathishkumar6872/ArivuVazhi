# App release keys and activation

Each Android build of the student app carries its own encrypted release token. The backend uses that token to recognise the build, and can deprecate or revoke any single build, or require a minimum build. The token on its own never grants API access.

## Design

| Item | Choice |
|---|---|
| Release identity | `SATHISH-ARIVUVAZHI-{VERSION}`, e.g. `SATHISH-ARIVUVAZHI-1.0.1`. This is metadata, not a secret. |
| Cipher | AES-256-GCM, with a 12-byte random nonce for every token and a 16-byte tag. |
| Token format | `avr1.<keyVersion>.<nonce>.<ciphertext>.<tag>`. Every part is base64url. |
| Authenticated data | `arivuvazhi-release\|avr1\|<keyVersion>`. Relabelling the key version breaks the tag. |
| Payload | `applicationId`, `releaseId`, `releaseIdentity`, `versionName`, `buildNumber`, `platform`, `releaseChannel`, `issuedAt`, `keyVersion` |
| Registry match | The backend stores the token's SHA-256. A token is accepted only if it is the exact token registered for its release. |

Each purpose has its own key, and no key is reused for another purpose:

| Key | Variable or location | Used for |
|---|---|---|
| `RELEASE_MASTER_KEYS` | backend env | Release tokens |
| `JWT_ACCESS_SECRET` | backend env | Access tokens (15 min) |
| `JWT_REFRESH_SECRET` | backend env | Refresh tokens (30 days, rotated) |
| `ENCRYPTION_KEY` | backend env | Stored provider secrets (ChatGPT login, API keys) |
| APK signing keystore | `student-mobile-flutter/android` signing config. **Today this is still the Android debug keystore; a dedicated release keystore is pending.** | Android signing |

Code:
- `backend/src/release-crypto.ts`: token encryption and decryption, and the pure release checks.
- `backend/src/release.ts`: activation, sessions, revocation.
- `backend/src/routes/release.ts`: the API routes.

## How a phone gets in

1. **App start.** The app sends its embedded token to `POST /api/v1/app/activate`. The endpoint allows 30 requests per IP per 15 minutes.
2. **Backend checks.** The backend decrypts the token, verifies the tag, and finds the release. It then checks:
   - the application ID and platform;
   - that the token hash matches the registered one;
   - the release status;
   - the minimum build.
3. **First launch.** The backend creates an installation and returns a server-generated `installationId` and `installationSecret`. These are 32 random bytes; only their SHA-256 is stored. The app keeps them in secure storage.
4. **Later launches.** The app sends the stored ID and secret, and the backend reuses that installation.
5. **Every request.** The app sends `X-App-Installation: <id>.<secret>`.
6. **Login and register.** These bind the session to the installation. The access token carries `inst`, and the refresh token record stores `installationId`.
7. **Protected APIs.** Each request checks:
   - the JWT;
   - the user;
   - for mobile sessions, that the installation is not revoked;
   - that the release is not revoked or archived;
   - that the build is not below the minimum.

   The installation check is cached for 30 seconds, so an admin change takes effect within 30 seconds.

**Copied tokens.** A copied token only creates a separate installation. That installation still needs a real student login. One network can create at most 20 new installations per hour; the admin can change this.

**Error codes:**

| Code | HTTP status | What the app does |
|---|---|---|
| `APP_UPDATE_REQUIRED` | 426 | Shows the update screen, with `minBuild` and `updateUrl` |
| `APP_RELEASE_REVOKED` | 426 | Shows the update screen |
| `SESSION_REVOKED` | 401 | The installation was signed out |
| `APP_ACTIVATION_REQUIRED` | 401 | Bad installation credentials; the app re-activates |
| `RELEASE_TOKEN_INVALID` | 403 | — |
| `RELEASE_TOKEN_MALFORMED` | 403 | — |
| `RELEASE_KEY_UNKNOWN` | 403 | — |
| `RELEASE_UNKNOWN` | 403 | — |
| `RELEASE_NOT_ACTIVE` | 403 | — |
| `RELEASE_APP_MISMATCH` | 403 | — |
| `RELEASE_PLATFORM_MISMATCH` | 403 | — |
| `ACTIVATION_RATE_LIMITED` | 429 | — |
| `RELEASE_KEYS_NOT_CONFIGURED` | 503 | The app carries on without activation |

Offline practice answers stay queued on the phone. Nothing is deleted when an update is required.

## Pilot transition

The **Require app activation** switch is in Admin → App releases. It is **off** by default.

- **While off:** older APKs (no token), the student web app and the admin portal all work as before. New APKs still activate and bind their sessions.
- **When on:** a mobile client without an activated installation gets `APP_UPDATE_REQUIRED`. Turn it on only after pilot students have installed a build with a token.

## Master key

1. Generate a key from `backend/`:

   ```
   npm run release:keygen
   ```

   It prints `v1:<base64 32 bytes>`.

2. Set the variables in `backend/.env` (git-ignored) **and** in the Render dashboard (Environment):

   ```
   RELEASE_MASTER_KEYS=v1:<key>
   RELEASE_ACTIVE_KEY_VERSION=v1
   ```

The backend reads keys only from the environment. It never logs them, never derives them from names or versions, and does not create keys at start-up.

- **Bad value.** A malformed key, a key that is not 32 bytes, a duplicate version, or an active version that is not listed: the backend refuses to start.
- **Missing keys.** The rest of the API runs, and activation answers `RELEASE_KEYS_NOT_CONFIGURED`.

**Rotation:**

1. Add `v2` and set `RELEASE_ACTIVE_KEY_VERSION=v2`:

   ```
   RELEASE_MASTER_KEYS=v1:<old>,v2:<new>
   RELEASE_ACTIVE_KEY_VERSION=v2
   ```

2. New releases use `v2`. Old releases keep working with `v1`.
3. When no active release uses `v1`, remove it from the list.

**Compromised key:**

1. Remove that version from `RELEASE_MASTER_KEYS` on Render. Its tokens then fail with `RELEASE_KEY_UNKNOWN`.
2. Revoke its releases in Admin → App releases.
3. Ship a build made with the new key.

## Making a release

From `backend/`, with the keys in `.env`:

1. Bump the version in `student-mobile-flutter/pubspec.yaml`, for example `version: 1.0.2+3`. Every build needs a new build number.
2. Register the release. This writes `student-mobile-flutter/.release/release.json`, which is git-ignored.
   - Draft, to activate later in Admin → App releases:

     ```
     npm run release:create -- --channel pilot --notes "what changed"
     ```

   - Or active straight away:

     ```
     npm run release:create -- --activate --channel pilot
     ```

3. Build the APK from `student-mobile-flutter/`:

   ```
   flutter build apk --release --dart-define-from-file=.release/release.json
   ```

4. Verify the APK from `backend/`:

   ```
   npm run release:verify -- ../student-mobile-flutter/build/app/outputs/flutter-apk/app-release.apk
   ```

   It prints the identity the token decrypts to, and whether the APK contains it.

5. Share the APK, then set **Update link** in Admin → App releases.
6. Once students have moved to the new build:
   - deprecate or revoke the older builds; or
   - raise **Minimum Android build**.

Never commit `.release/` or any key. Never reuse a token: `release:create` refuses a build number that is already registered.

## Admin → App releases

The page shows:
- **Release list:** identity, build, channel, key version, status, installations (active / total), activations and last activation.
- **Status change:** active, deprecated, revoked or archived. A draft can only move forward.
- **Update policy:** the activation switch, minimum Android build, update link, and new installs per network per hour.
- **Release details:** installations, with sign-out, and history.

Only admins can see or change releases. Every change is written to `AuditLog`. The page never shows the master key or the token.

## Tests

The automated tests run with `npm test`, in `backend/src/release.test.ts` (19 tests):
- valid token;
- malformed token;
- modified ciphertext;
- wrong tag;
- relabelled key version;
- unknown key version;
- missing keys;
- key rotation and removal;
- active, revoked, deprecated and draft releases;
- builds below and at the minimum;
- wrong application ID;
- wrong platform;
- unregistered release or token;
- build mismatch.

The end-to-end checks against a running backend were run on 30 Nov 2026 with a script in the developer's scratchpad (17/17 passed):
- activation;
- repeated activation;
- token replay;
- wrong installation secret;
- modified token;
- wrong platform;
- session binding;
- web and old-app login compatibility;
- student refused from release admin;
- installation revocation, for both the access token and refresh;
- release revocation, for both the API and activation;
- other releases unaffected;
- activation rate limit;
- a backend restart with existing releases.

## Limitations

- **Old apps are told apart by user agent.** The backend recognises an "old mobile app" by Dart's user agent (`Dart/…`). A client can fake a browser user agent. Mobile release checks protect honest app traffic and allow builds to be retired. They do not stop a determined client from calling the API with a valid student login, as the web app does.
- **Tokens can be extracted.** The token sits inside the APK and can be pulled out. Registry checks, per-install secrets, the install limit, rate limits and the required login reduce abuse but cannot prevent it.
- **No device attestation.** There is no Play Integrity or hardware attestation, so the installation ID proves this install, not a physical device.
- **The install limit is per IP address.** On Render, the client IP is taken from the first forwarded hop (`trust proxy` = 1). Students behind one shared network count together.
- **APKs are signed with the debug keystore.** Anyone could re-sign a modified APK. A private release keystore should replace it before a wider rollout.
- **Changes take up to 30 seconds** to apply to sessions that are already signed in, because of the cache.
