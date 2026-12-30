#!/usr/bin/env python3
"""Get a development profile for the iPhone and sign the release IPA.

`npm run ios:sign` runs this file inside WSL. It:

  1. checks the packaged release IPA against its provenance sidecar,
  2. reads the xtool login token, signing identity and anisette state,
  3. registers the iPhone and App ID if needed and downloads a development
     provisioning profile that includes the iPhone's UDID,
  4. signs the IPA with zsign (downloaded once, pinned to v1.1.3) and repacks
     the archive with its original modes and compression,
  5. verifies the zip, Info.plist, profile, CodeResources and Mach-O signature,
  6. writes release/ios/FinanceHub-<version>-signed.ipa and its sidecar.

The canonical unsigned IPA and its provenance sidecar are never changed.
"""
from __future__ import annotations

import argparse
import base64
import datetime
import glob
import gzip
import hashlib
import json
import os
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile

APPLE_EPOCH_OFFSET = 978307200
ZSIGN_VERSION = "v1.1.3"
ZSIGN_URL = (
    "https://github.com/zhlynn/zsign/releases/download/"
    f"{ZSIGN_VERSION}/zsign-linux-x86_64.tar.gz"
)
ZSIGN_SHA256 = "e384af9432a86d72262436f6df32c39d4193a31fcde5349f1ac6c3c293c8b8b2"

DS_BASE = "https://developerservices2.apple.com/services/QH65B2/"
DS_CLIENT_ID = "XABBG36SBA"
DS_PROTOCOL = "QH65B2"
XCODE_VERSION = "26.5 (17F42)"

UDID_RE = re.compile(
    r"^(?:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9A-Fa-f]{24,25}|[0-9A-Fa-f]{40})$"
)


def step(message):
    print(f"\n▸ {message}")


def fail(message):
    print(f"ios:sign — {message}", file=sys.stderr)
    sys.exit(1)


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc)


def iso_z(moment):
    return moment.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def aware_utc(moment):
    if moment.tzinfo is None:
        return moment.replace(tzinfo=datetime.timezone.utc)
    return moment.astimezone(datetime.timezone.utc)


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def write_json_atomic(path, data):
    temporary = f"{path}.tmp-{os.getpid()}"
    try:
        with open(temporary, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def open_plist(path):
    with open(path, "rb") as stream:
        return plistlib.loads(stream.read())


def default_data_dir():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(
        os.path.expanduser("~"), ".config"
    )
    return os.path.join(base, "xtool", "data")


def validate_udid(value, label="UDID"):
    candidate = value.strip().upper()
    if not UDID_RE.match(candidate):
        fail(f"{label} '{value}' is not a valid iPhone UDID.")
    return candidate


def connected_udids():
    try:
        result = subprocess.run(
            ["idevice_id", "-l"],
            capture_output=True,
            text=True,
            timeout=8,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return []
    found = []
    for line in result.stdout.splitlines():
        candidate = line.strip().upper()
        if UDID_RE.match(candidate) and candidate not in found:
            found.append(candidate)
    return found


def device_name_for(udid, connected):
    if udid in connected:
        try:
            result = subprocess.run(
                ["ideviceinfo", "-u", udid, "-k", "DeviceName"],
                capture_output=True,
                text=True,
                timeout=8,
            )
            name = result.stdout.strip()
            if result.returncode == 0 and name:
                return name
        except (FileNotFoundError, subprocess.TimeoutExpired):
            pass
    return ""


def resolve_target(root, cli_udid, env_udid, cli_name):
    cache_path = os.path.join(root, "release", "ios", "signing-target.json")
    cached = {}
    if os.path.exists(cache_path):
        try:
            cached = json.loads(open(cache_path, encoding="utf-8").read())
        except (OSError, ValueError):
            cached = {}
    cached_udid = ""
    if isinstance(cached.get("udid"), str) and UDID_RE.match(cached["udid"].strip()):
        cached_udid = cached["udid"].strip().upper()

    connected = connected_udids()
    if cli_udid:
        udid = validate_udid(cli_udid, "--udid")
        source = "--udid"
    elif env_udid:
        udid = validate_udid(env_udid, "FINANCEHUB_IOS_UDID")
        source = "FINANCEHUB_IOS_UDID"
    elif len(connected) == 1:
        udid = connected[0]
        source = "connected iPhone"
    elif len(connected) > 1:
        if cached_udid in connected:
            udid = cached_udid
            source = "connected iPhone (saved target)"
        else:
            fail(
                "More than one iPhone is connected ("
                + ", ".join(connected)
                + "). Pass --udid <UDID> to choose one."
            )
    elif cached_udid:
        udid = cached_udid
        source = "saved target"
    else:
        fail(
            "No iPhone is connected and no saved target exists. Connect and trust the "
            "iPhone, or pass --udid <UDID> once (or set FINANCEHUB_IOS_UDID). The "
            "target is saved in release/ios/signing-target.json for later runs."
        )

    name = (cli_name or "").strip()
    if not name:
        name = device_name_for(udid, connected)
    if not name and cached_udid == udid:
        name = str(cached.get("deviceName") or "").strip()
    if not name:
        name = "iPhone"
    return udid, source, name, cache_path


def load_xtool_login(data_dir):
    token_path = os.path.join(data_dir, "XTLAuthToken")
    if not os.path.exists(token_path):
        fail(
            "Not signed in to xtool. In WSL run: "
            "xtool auth login -u <Apple ID> -m password"
        )
    try:
        raw = json.loads(open(token_path, encoding="utf-8").read())
    except (OSError, ValueError) as exc:
        fail(f"Could not read the xtool login token ({exc}). Run xtool auth login in WSL.")
    account = raw.get("xcode", raw)
    if isinstance(account, dict) and "_0" in account:
        account = account["_0"]
    if not isinstance(account, dict):
        fail("The xtool login token has an unexpected format. Run xtool auth login in WSL.")

    token = account.get("token")
    adsid = account.get("adsid")
    team_id = str(account.get("teamID") or "").strip()
    if not token or not adsid:
        fail("The xtool login token is incomplete. Run xtool auth login in WSL.")
    if not team_id:
        candidates = [
            name
            for name in os.listdir(data_dir)
            if re.fullmatch(r"[A-Z0-9]{10}", name)
            and os.path.isfile(os.path.join(data_dir, name))
        ]
        if len(candidates) == 1:
            team_id = candidates[0]
    if not re.fullmatch(r"[A-Z0-9]{10}", team_id):
        fail("The xtool login token has no team ID. Run xtool auth login in WSL.")

    expiry = account.get("expiry")
    if isinstance(expiry, (int, float)):
        unix_expiry = expiry + APPLE_EPOCH_OFFSET if expiry < 1_500_000_000 else expiry
        if unix_expiry < time.time():
            fail(
                "The xtool login has expired. In WSL run: "
                "xtool auth login -u <Apple ID> -m password"
            )
    return token, adsid, team_id


def load_identity(data_dir, team_id):
    path = os.path.join(data_dir, team_id)
    if not os.path.exists(path):
        fail(
            f"The xtool signing identity for team {team_id} is missing. Run "
            "`cd ios/FinanceHub && xtool dev build` in WSL once to create it."
        )
    try:
        identity = open_plist(path)
    except Exception as exc:
        fail(f"Could not read the xtool signing identity ({exc}).")
    private = identity.get("privateKey")
    key_data = private.get("data") if isinstance(private, dict) else None
    if isinstance(key_data, bytes):
        key_pem = key_data.decode("utf-8")
    elif isinstance(key_data, str):
        key_pem = key_data
    else:
        fail("The xtool signing identity has no private key. Recreate it with xtool dev build.")
    if "PRIVATE KEY" not in key_pem:
        fail("The xtool signing identity private key is unreadable.")
    certificate = identity.get("certificate")
    if not isinstance(certificate, (bytes, bytearray)):
        fail("The xtool signing identity has no certificate. Recreate it with xtool dev build.")
    certificate = bytes(certificate)
    return key_pem, certificate, certificate_sha1(certificate)


def certificate_sha1(der):
    # Apple names certificates by their SHA-1 fingerprint in provisioning
    # profiles. This is an identifier fixed by Apple's format, not a security
    # hash, so it is computed here directly and never used for passwords or data.
    data = bytes(der)
    bit_length = len(data) * 8
    data += b"\x80"
    data += b"\x00" * ((56 - len(data) % 64) % 64)
    data += struct.pack(">Q", bit_length)
    h0, h1, h2, h3, h4 = 0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0
    for offset in range(0, len(data), 64):
        words = list(struct.unpack(">16I", data[offset : offset + 64])) + [0] * 64
        for i in range(16, 80):
            mixed = words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16]
            words[i] = ((mixed << 1) | (mixed >> 31)) & 0xFFFFFFFF
        a, b, c, d, e = h0, h1, h2, h3, h4
        for i in range(80):
            if i < 20:
                f = (b & c) | ((~b & 0xFFFFFFFF) & d)
                k = 0x5A827999
            elif i < 40:
                f = b ^ c ^ d
                k = 0x6ED9EBA1
            elif i < 60:
                f = (b & c) | (b & d) | (c & d)
                k = 0x8F1BBCDC
            else:
                f = b ^ c ^ d
                k = 0xCA62C1D6
            temp = ((((a << 5) | (a >> 27)) & 0xFFFFFFFF) + f + e + k + words[i]) & 0xFFFFFFFF
            e, d, c, b, a = d, c, ((b << 30) | (b >> 2)) & 0xFFFFFFFF, a, temp
        h0 = (h0 + a) & 0xFFFFFFFF
        h1 = (h1 + b) & 0xFFFFFFFF
        h2 = (h2 + c) & 0xFFFFFFFF
        h3 = (h3 + d) & 0xFFFFFFFF
        h4 = (h4 + e) & 0xFFFFFFFF
    return "".join(f"{value:08x}" for value in (h0, h1, h2, h3, h4))


def certificate_pem(der):
    encoded = base64.b64encode(der).decode("ascii")
    lines = [encoded[index : index + 64] for index in range(0, len(encoded), 64)]
    return "-----BEGIN CERTIFICATE-----\n" + "\n".join(lines) + "\n-----END CERTIFICATE-----\n"


def load_anisette(data_dir):
    uid_path = os.path.join(data_dir, "XTLLocalUserUID")
    if not os.path.exists(uid_path):
        fail("The xtool device state is missing. Run xtool dev build or xtool auth login in WSL.")
    uid = open(uid_path, encoding="utf-8").read().strip()
    try:
        identifier = uuid.UUID(uid).bytes
    except ValueError:
        fail("The xtool device state has an invalid device ID.")

    states = sorted(
        glob.glob(os.path.join(data_dir, "XTLProvisioningInfo-*")),
        key=os.path.getmtime,
        reverse=True,
    )
    if not states:
        fail("The xtool anisette state is missing. Run xtool dev build or xtool auth login in WSL.")
    state = open(states[0], "rb").read()

    base_url = (os.environ.get("XTL_ANISETTE_URL") or "http://127.0.0.1:6969").rstrip("/")
    try:
        with urllib.request.urlopen(f"{base_url}/v3/client_info", timeout=10) as response:
            client = json.loads(response.read())
        body = json.dumps(
            {
                "identifier": base64.b64encode(identifier).decode("ascii"),
                "adi_pb": base64.b64encode(state).decode("ascii"),
            }
        ).encode("utf-8")
        request = urllib.request.Request(
            f"{base_url}/v3/get_headers",
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=60) as response:
            headers = json.loads(response.read())
    except Exception as exc:
        fail(
            f"The anisette server at {base_url} is not answering ({exc}). Start it in "
            "WSL with `systemctl --user start anisette-server`, or set "
            "XTL_ANISETTE_URL to a working server."
        )

    for key in ("X-Apple-I-MD", "X-Apple-I-MD-M", "X-Apple-I-MD-RINFO"):
        if not headers.get(key):
            fail(f"The anisette server did not return {key}.")
    client_info = client.get("client_info")
    if not client_info:
        fail("The anisette server did not return client_info.")
    return uid, client_info, headers


def describe_failure(response):
    if not isinstance(response, dict):
        return "no readable response"
    parts = [f"resultCode {response.get('resultCode')}"]
    for key in ("userString", "errorMessage"):
        if response.get(key):
            parts.append(f"{key}: {response[key]}")
    return ", ".join(parts)


class DeveloperServices:
    def __init__(self, token, adsid, uid, client_info, anisette):
        self.token = token
        self.adsid = adsid
        self.uid = uid
        self.client_info = client_info
        self.anisette = anisette
        self.local_user_id = hashlib.sha256(uid.upper().encode("utf-8")).hexdigest().upper()

    def headers(self, use_srl=False):
        headers = {
            "Accept-Language": "en-US",
            "Accept": "text/x-xml-plist",
            "Content-Type": "text/x-xml-plist",
            "User-Agent": "Xcode",
            "X-Xcode-Version": XCODE_VERSION,
            "X-Apple-I-Identity-Id": self.adsid,
            "X-Apple-App-Info": "com.apple.gs.xcode.auth",
            "X-Apple-GS-Token": self.token,
            "X-Apple-Locale": "en_US",
            "X-Apple-I-TimeZone": "UTC",
            "X-Apple-I-Client-Time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "X-Apple-I-MD-RINFO": str(self.anisette["X-Apple-I-MD-RINFO"]),
            "X-Apple-I-MD-M": self.anisette["X-Apple-I-MD-M"],
            "X-Apple-I-MD": self.anisette["X-Apple-I-MD"],
            "X-Apple-I-MD-LU": self.local_user_id,
            "X-Mme-Device-Id": self.uid.upper(),
            "X-MMe-Client-Info": self.client_info,
        }
        if use_srl:
            headers["X-Apple-I-SRL-NO"] = "0"
        return headers

    def call(self, action, params=None, use_srl=False):
        body = {
            "clientId": DS_CLIENT_ID,
            "protocolVersion": DS_PROTOCOL,
            "requestId": str(uuid.uuid4()).upper(),
        }
        if params:
            body.update(params)
        request = urllib.request.Request(
            f"{DS_BASE}{action}?clientId={DS_CLIENT_ID}",
            data=plistlib.dumps(body, fmt=plistlib.FMT_XML),
            headers=self.headers(use_srl),
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                return plistlib.loads(raw)
            except Exception:
                fail(f"Apple Developer Services {action} returned HTTP {exc.code}.")
        except urllib.error.URLError as exc:
            fail(f"Could not reach Apple Developer Services ({exc.reason}). Check the network and retry.")
        if raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        try:
            return plistlib.loads(raw)
        except Exception:
            fail(f"Apple Developer Services {action} returned an unreadable response.")

    @staticmethod
    def ok(response, label):
        if not isinstance(response, dict) or response.get("resultCode") != 0:
            fail(f"Apple Developer Services could not {label}: {describe_failure(response)}")
        return response


def ipa_layout(archive):
    candidates = [
        name
        for name in archive.namelist()
        if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)
    ]
    if len(candidates) != 1:
        fail("The release IPA must contain exactly one app bundle at Payload/<name>.app.")
    info_path = candidates[0]
    prefix = info_path[: -len("Info.plist")]
    info = plistlib.loads(archive.read(info_path))
    executable = info.get("CFBundleExecutable")
    if not executable:
        fail("The release IPA Info.plist has no CFBundleExecutable.")
    return {
        "prefix": prefix,
        "info_path": info_path,
        "binary_path": prefix + executable,
        "resources_path": prefix + "_CodeSignature/CodeResources",
        "profile_path": prefix + "embedded.mobileprovision",
        "info": info,
    }


def check_release_ipa(root, version):
    release_dir = os.path.join(root, "release", "ios")
    ipa_path = os.path.join(release_dir, f"FinanceHub-{version}.ipa")
    stamp_path = f"{ipa_path}.json"
    if not os.path.exists(ipa_path):
        fail(
            f"release/ios/FinanceHub-{version}.ipa is missing. Run "
            "`npm run ios:package -- --skip-bundle --skip-build` first."
        )
    if not os.path.exists(stamp_path):
        fail(
            "The release IPA has no provenance sidecar. Run "
            "`npm run ios:package -- --skip-bundle --skip-build` again."
        )
    try:
        stamp = json.loads(open(stamp_path, encoding="utf-8").read())
    except (OSError, ValueError) as exc:
        fail(f"The release IPA provenance could not be read ({exc}). Repackage it.")
    digest = sha256_file(ipa_path)
    size = os.path.getsize(ipa_path)
    if stamp.get("version") != version:
        fail(
            f"The release IPA provenance is for {stamp.get('version')}, not {version}. "
            "Repackage it."
        )
    if stamp.get("sha256") != digest or stamp.get("bytes") != size:
        fail(
            "The release IPA does not match its provenance sidecar. Repackage it with "
            "`npm run ios:package -- --skip-bundle --skip-build`."
        )
    return release_dir, ipa_path, digest


def parse_profile(profile_data):
    start = profile_data.find(b"<?xml")
    end = profile_data.rfind(b"</plist>")
    if start < 0 or end < start:
        fail("Apple returned a provisioning profile without a readable plist.")
    return plistlib.loads(profile_data[start : end + len(b"</plist>")])


def profile_problems(profile, udid, team_id, target_bundle, cert_sha1, moment):
    problems = []
    entitlements = profile.get("Entitlements") or {}
    wanted_app_id = f"{team_id}.{target_bundle}"
    if entitlements.get("application-identifier") != wanted_app_id:
        problems.append(
            "application-identifier is "
            f"{entitlements.get('application-identifier')}, not {wanted_app_id}"
        )
    if entitlements.get("com.apple.developer.team-identifier") != team_id:
        problems.append("team identifier does not match")
    if entitlements.get("get-task-allow") is not True:
        problems.append("get-task-allow is not true")
    if profile.get("TeamIdentifier") != [team_id]:
        problems.append("TeamIdentifier does not match")
    devices = [str(item).upper() for item in (profile.get("ProvisionedDevices") or [])]
    if udid.upper() not in devices:
        problems.append(f"ProvisionedDevices does not include {udid}")
    expiry = profile.get("ExpirationDate")
    if not isinstance(expiry, datetime.datetime):
        problems.append("ExpirationDate is missing")
    elif aware_utc(expiry) <= moment:
        problems.append(f"profile expired at {iso_z(aware_utc(expiry))}")
    certificates = profile.get("DeveloperCertificates") or []
    fingerprints = [certificate_sha1(item) for item in certificates]
    if cert_sha1.lower() not in fingerprints:
        problems.append("profile does not include the xtool signing certificate")
    return problems


def ensure_profile(ds, team_id, app_id_id, udid, target_bundle, cert_sha1):
    for attempt in range(3):
        params = {"teamId": team_id, "appIdId": app_id_id, "DTDK_Platform": "ios"}
        response = ds.call("ios/downloadTeamProvisioningProfile.action", params)
        if not isinstance(response, dict) or response.get("resultCode") != 0:
            fallback = {"teamId": team_id, "appIdId": app_id_id}
            response = ds.call("ios/downloadTeamProvisioningProfile.action", fallback)
        ds.ok(response, "download the development provisioning profile")
        package = response.get("provisioningProfile")
        profile_data = None
        if isinstance(package, dict):
            for key in ("encodedProfile", "provisioningProfile", "data"):
                if isinstance(package.get(key), (bytes, bytearray)):
                    profile_data = bytes(package[key])
                    break
        if profile_data is None and isinstance(response.get("encodedProfile"), (bytes, bytearray)):
            profile_data = bytes(response["encodedProfile"])
        if profile_data is None:
            fail("Apple returned no provisioning profile data.")
        profile = parse_profile(profile_data)
        problems = profile_problems(
            profile, udid, team_id, target_bundle, cert_sha1, now_utc()
        )
        if not problems:
            return profile_data, profile
        if attempt < 2:
            print(f"  Profile not ready ({'; '.join(problems)}); retrying in 2s.")
            time.sleep(2)
    fail(
        "Apple returned a profile that cannot sign this build: " + "; ".join(problems)
    )


def ensure_zsign():
    override = os.environ.get("FINANCEHUB_ZSIGN")
    if override:
        binary = os.path.expanduser(override)
        if not os.path.isfile(binary):
            fail(f"FINANCEHUB_ZSIGN points to a missing file: {override}")
        if not os.access(binary, os.X_OK):
            try:
                os.chmod(binary, 0o755)
            except OSError:
                fail(f"FINANCEHUB_ZSIGN is not executable: {override}")
        return binary

    cache_root = os.environ.get("XDG_CACHE_HOME") or os.path.join(
        os.path.expanduser("~"), ".cache"
    )
    tool_dir = os.path.join(cache_root, "financehub-ios-sign", ZSIGN_VERSION)
    binary = os.path.join(tool_dir, "zsign")
    if os.path.isfile(binary) and os.access(binary, os.X_OK):
        return binary

    step(f"Downloading zsign {ZSIGN_VERSION}")
    os.makedirs(tool_dir, exist_ok=True)
    archive = os.path.join(tool_dir, f"zsign.tar.gz.tmp-{os.getpid()}")
    temporary = os.path.join(tool_dir, f"zsign.tmp-{os.getpid()}")
    try:
        request = urllib.request.Request(
            ZSIGN_URL, headers={"User-Agent": "financehub-ios-sign"}
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            with open(archive, "wb") as stream:
                shutil.copyfileobj(response, stream)
        digest = sha256_file(archive)
        if digest != ZSIGN_SHA256:
            fail(
                f"The zsign download checksum {digest} does not match {ZSIGN_SHA256}."
            )
        found = None
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar.getmembers():
                name = os.path.basename(member.name)
                if (
                    member.isfile()
                    and name == "zsign"
                    and not member.name.startswith("/")
                    and ".." not in member.name.split("/")
                ):
                    found = member
                    break
            if found is None:
                fail("The zsign archive did not contain a zsign binary.")
            with tar.extractfile(found) as source:
                with open(temporary, "wb") as stream:
                    shutil.copyfileobj(source, stream)
        os.chmod(temporary, 0o755)
        os.replace(temporary, binary)
        return binary
    except SystemExit:
        raise
    except Exception as exc:
        fail(
            f"Could not download zsign {ZSIGN_VERSION} ({exc}). Set FINANCEHUB_ZSIGN "
            "to a local zsign binary to use it without the download."
        )
    finally:
        for path in (archive, temporary):
            if os.path.exists(path):
                try:
                    os.unlink(path)
                except OSError:
                    pass


def repack_ipa(original_ipa, signed_ipa_zip, output_path):
    with zipfile.ZipFile(original_ipa) as original:
        original_attrs = {item.filename: item.external_attr for item in original.infolist()}
    with zipfile.ZipFile(signed_ipa_zip) as source:
        with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as target:
            for item in source.infolist():
                data = source.read(item.filename)
                if item.filename in original_attrs:
                    attr = original_attrs[item.filename]
                elif item.filename.endswith("/"):
                    attr = 0o40755 << 16
                else:
                    attr = 0o100777 << 16
                date_time = item.date_time if item.date_time[0] >= 1980 else (1980, 1, 1, 0, 0, 0)
                info = zipfile.ZipInfo(item.filename, date_time=date_time)
                info.create_system = 3
                info.external_attr = attr
                info.compress_type = zipfile.ZIP_DEFLATED
                target.writestr(
                    info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9
                )
    with zipfile.ZipFile(signed_ipa_zip) as source:
        with zipfile.ZipFile(output_path) as repacked:
            if repacked.testzip() is not None:
                fail("The repacked IPA failed its zip integrity check.")
            before = {item.filename: hashlib.sha256(source.read(item.filename)).hexdigest() for item in source.infolist()}
            after = {item.filename: hashlib.sha256(repacked.read(item.filename)).hexdigest() for item in repacked.infolist()}
            order_before = [item.filename for item in source.infolist()]
            order_after = [item.filename for item in repacked.infolist()]
            if before != after or order_before != order_after:
                fail("The repacked IPA contents differ from the zsign output.")


def hash_function(hash_type):
    if hash_type == 1:
        return hashlib.sha1
    if hash_type == 2:
        return hashlib.sha256
    if hash_type == 3:
        return lambda data: hashlib.sha256(data).digest()[:20]
    if hash_type == 4:
        return hashlib.sha384
    return None


def verify_slice_signature(slice_bytes, label, work_dir, info_bytes, resources_bytes,
                           expected_bundle, expected_team, expected_entitlements):
    problems = []
    if len(slice_bytes) < 32:
        return [f"{label}: binary is too short"]
    magic = struct.unpack("<I", slice_bytes[:4])[0]
    if magic == 0xFEEDFACF:
        header_size = 32
    elif magic == 0xFEEDFACE:
        header_size = 28
    else:
        return [f"{label}: not a Mach-O binary"]
    ncmds = struct.unpack("<I", slice_bytes[16:20])[0]
    cursor = header_size
    signature_range = None
    for _ in range(ncmds):
        if cursor + 8 > len(slice_bytes):
            problems.append(f"{label}: load commands run past the end of the binary")
            break
        cmd, cmd_size = struct.unpack("<II", slice_bytes[cursor : cursor + 8])
        if cmd_size < 8:
            problems.append(f"{label}: invalid load command size")
            break
        if cmd == 0x1D and cursor + 16 <= len(slice_bytes):
            signature_range = struct.unpack("<II", slice_bytes[cursor + 8 : cursor + 16])
        cursor += cmd_size
    if signature_range is None:
        return problems + [f"{label}: no LC_CODE_SIGNATURE"]
    data_offset, data_size = signature_range
    if data_offset + data_size > len(slice_bytes):
        return problems + [f"{label}: code signature runs past the end of the binary"]
    superblob = slice_bytes[data_offset : data_offset + data_size]
    if len(superblob) < 12:
        return problems + [f"{label}: code signature is truncated"]
    blob_magic, blob_length, blob_count = struct.unpack(">III", superblob[:12])
    if blob_magic != 0xFADE0CC0 or blob_length > len(superblob):
        return problems + [f"{label}: unexpected code signature SuperBlob"]

    blobs = {}
    for index in range(blob_count):
        entry = 12 + index * 8
        if entry + 8 > len(superblob):
            problems.append(f"{label}: truncated signature index")
            break
        blob_type, offset = struct.unpack(">II", superblob[entry : entry + 8])
        if offset + 8 > len(superblob):
            problems.append(f"{label}: signature blob {hex(blob_type)} is out of range")
            continue
        magic_here, length_here = struct.unpack(">II", superblob[offset : offset + 8])
        if offset + length_here > len(superblob):
            problems.append(f"{label}: signature blob {hex(blob_type)} is truncated")
            continue
        blobs[blob_type] = (offset, length_here, magic_here)

    if 0 not in blobs:
        return problems + [f"{label}: no CodeDirectory"]
    cd_offset, cd_length, cd_magic = blobs[0]
    code_directory = superblob[cd_offset : cd_offset + cd_length]
    if cd_magic != 0xFADE0C02 or len(code_directory) < 44:
        return problems + [f"{label}: unexpected CodeDirectory"]
    (
        _magic,
        _length,
        version,
        _flags,
        hash_offset,
        ident_offset,
        n_special,
        n_code,
        code_limit,
    ) = struct.unpack(">IIIIIIIII", code_directory[:36])
    hash_size, hash_type, _platform, page_shift = struct.unpack(">BBBB", code_directory[36:40])
    hasher = hash_function(hash_type)
    if hasher is None:
        return problems + [f"{label}: unsupported CodeDirectory hash type {hash_type}"]
    if page_shift < 12 or page_shift > 20:
        return problems + [f"{label}: unexpected CodeDirectory page size"]
    page_size = 1 << page_shift
    cursor = 44
    if version >= 0x20100:
        cursor += 4
    team_offset = 0
    if version >= 0x20200:
        team_offset = struct.unpack(">I", code_directory[cursor : cursor + 4])[0]
        cursor += 4
    if version >= 0x20300 and code_limit == 0 and cursor + 12 <= len(code_directory):
        code_limit = struct.unpack(">Q", code_directory[cursor + 4 : cursor + 12])[0]
    try:
        identifier = code_directory[
            ident_offset : code_directory.index(b"\0", ident_offset)
        ].decode("utf-8")
        team = (
            code_directory[team_offset : code_directory.index(b"\0", team_offset)].decode("utf-8")
            if team_offset
            else ""
        )
    except (ValueError, UnicodeDecodeError):
        return problems + [f"{label}: unreadable CodeDirectory identifier"]

    if identifier != expected_bundle:
        problems.append(f"{label}: CodeDirectory identifier is {identifier}, not {expected_bundle}")
    if team != expected_team:
        problems.append(f"{label}: CodeDirectory team is {team or '(empty)'}, not {expected_team}")

    expected_pages = (code_limit + page_size - 1) // page_size
    if n_code != expected_pages:
        problems.append(f"{label}: CodeDirectory covers {n_code} pages, expected {expected_pages}")
    if hash_offset + n_code * hash_size > len(code_directory):
        problems.append(f"{label}: CodeDirectory hash slots are truncated")
        return problems
    bad_pages = 0
    for index in range(min(n_code, expected_pages)):
        chunk = slice_bytes[
            index * page_size : min((index + 1) * page_size, code_limit)
        ]
        calculated = hasher(chunk).digest()
        stored = code_directory[
            hash_offset + index * hash_size : hash_offset + (index + 1) * hash_size
        ]
        if calculated != stored:
            bad_pages += 1
    if bad_pages:
        problems.append(f"{label}: {bad_pages} of {n_code} code page hashes do not match")

    def special_slot(slot):
        end = hash_offset - (slot - 1) * hash_size
        start = hash_offset - slot * hash_size
        if start < 0:
            return None
        return code_directory[start:end]

    if n_special < 3:
        problems.append(f"{label}: CodeDirectory has no resource slots")
    else:
        if special_slot(1) != hasher(info_bytes).digest():
            problems.append(f"{label}: Info.plist hash slot does not match")
        if special_slot(3) != hasher(resources_bytes).digest():
            problems.append(f"{label}: CodeResources hash slot does not match")
    if 2 in blobs:
        offset, length, _ = blobs[2]
        if n_special >= 2 and special_slot(2) != hasher(superblob[offset : offset + length]).digest():
            problems.append(f"{label}: requirements hash slot does not match")
    if 5 not in blobs:
        problems.append(f"{label}: no embedded entitlements blob")
    else:
        offset, length, _ = blobs[5]
        entitlements_blob = superblob[offset : offset + length]
        if n_special >= 5 and special_slot(5) != hasher(entitlements_blob).digest():
            problems.append(f"{label}: entitlements hash slot does not match")
        try:
            embedded = plistlib.loads(entitlements_blob[8:])
        except Exception:
            embedded = None
        if embedded != expected_entitlements:
            problems.append(f"{label}: embedded entitlements differ from the profile")
    if 7 in blobs:
        offset, length, _ = blobs[7]
        der_entitlements = superblob[offset : offset + length]
        if n_special >= 7 and special_slot(7) != hasher(der_entitlements).digest():
            problems.append(f"{label}: DER entitlements hash slot does not match")

    if 0x10000 not in blobs:
        problems.append(f"{label}: the signature is ad-hoc, not signed by a certificate")
    else:
        offset, length, signature_magic = blobs[0x10000]
        if signature_magic != 0xFADE0B01:
            problems.append(f"{label}: unexpected CMS signature blob")
        else:
            cms = superblob[offset + 8 : offset + length]
            openssl = shutil.which("openssl")
            if not openssl:
                problems.append(f"{label}: openssl is needed to verify the CMS signature")
            else:
                cms_path = os.path.join(work_dir, "cms.der")
                cd_path = os.path.join(work_dir, "cd.bin")
                with open(cms_path, "wb") as stream:
                    stream.write(cms)
                with open(cd_path, "wb") as stream:
                    stream.write(code_directory)
                try:
                    check = subprocess.run(
                        [
                            openssl,
                            "cms",
                            "-verify",
                            "-inform",
                            "DER",
                            "-in",
                            cms_path,
                            "-content",
                            cd_path,
                            "-binary",
                            "-noverify",
                            "-out",
                            os.devnull,
                        ],
                        capture_output=True,
                        text=True,
                        timeout=30,
                    )
                except subprocess.TimeoutExpired:
                    check = None
                if check is None or check.returncode != 0:
                    problems.append(f"{label}: CMS signature verification failed")
    return problems


def verify_macho_signature(binary, work_dir, info_bytes, resources_bytes,
                           expected_bundle, expected_team, expected_entitlements):
    problems = []
    if len(binary) < 8:
        return ["The app executable is too short to be a Mach-O binary"]
    big_magic = struct.unpack(">I", binary[:4])[0]
    if big_magic in (0xCAFEBABE, 0xCAFEBABF):
        slice_count = struct.unpack(">I", binary[4:8])[0]
        for index in range(slice_count):
            entry = 8 + index * 20
            if entry + 20 > len(binary):
                problems.append("Fat binary header is truncated")
                break
            _cpu_type, _cpu_subtype, offset, size, _align = struct.unpack(
                ">IIIII", binary[entry : entry + 20]
            )
            if offset + size > len(binary):
                problems.append(f"Fat slice {index} is out of range")
                continue
            problems.extend(
                verify_slice_signature(
                    binary[offset : offset + size],
                    f"Mach-O slice {index}",
                    work_dir,
                    info_bytes,
                    resources_bytes,
                    expected_bundle,
                    expected_team,
                    expected_entitlements,
                )
            )
        if slice_count == 0:
            problems.append("The fat binary has no slices")
    else:
        problems.extend(
            verify_slice_signature(
                binary,
                "Mach-O",
                work_dir,
                info_bytes,
                resources_bytes,
                expected_bundle,
                expected_team,
                expected_entitlements,
            )
        )
    return problems


def verify_signed_ipa(path, original_ipa, profile_data, team_id, target_bundle,
                      expected_entitlements, version, udid, cert_sha1, work_dir):
    problems = []
    with zipfile.ZipFile(original_ipa) as original, zipfile.ZipFile(path) as signed:
        bad_entry = signed.testzip()
        if bad_entry is not None:
            problems.append(f"ZIP integrity check failed at {bad_entry}")
        names = signed.namelist()
        if len(names) != len(set(names)):
            problems.append("The signed IPA has duplicate zip entries")
        for name in names:
            pieces = name.split("/")
            if name.startswith("/") or ".." in pieces or not name.startswith("Payload/"):
                problems.append(f"Unexpected zip path: {name}")
        original_layout = ipa_layout(original)
        layout = ipa_layout(signed)
        prefix = layout["prefix"]

        info_bytes = signed.read(layout["info_path"])
        signed_info = plistlib.loads(info_bytes)
        original_info = original_layout["info"]
        expected_info = dict(original_info)
        expected_info["CFBundleIdentifier"] = target_bundle
        if signed_info != expected_info:
            problems.append(
                "Info.plist differs from the release IPA by more than CFBundleIdentifier"
            )
        if signed_info.get("CFBundleShortVersionString") != version:
            problems.append(
                f"Info.plist version is {signed_info.get('CFBundleShortVersionString')}, not {version}"
            )
        if signed_info.get("CFBundleIdentifier") != target_bundle:
            problems.append(
                f"Info.plist CFBundleIdentifier is {signed_info.get('CFBundleIdentifier')}, not {target_bundle}"
            )
        if layout["binary_path"] != prefix + original_info.get("CFBundleExecutable", ""):
            problems.append("The app executable name changed")

        if layout["profile_path"] not in names:
            problems.append("embedded.mobileprovision is missing")
        elif signed.read(layout["profile_path"]) != profile_data:
            problems.append("embedded.mobileprovision does not match the downloaded profile")
        if layout["profile_path"] in names:
            embedded_profile = parse_profile(signed.read(layout["profile_path"]))
            problems.extend(
                profile_problems(
                    embedded_profile, udid, team_id, target_bundle, cert_sha1, now_utc()
                )
            )

        original_files = {name for name in original.namelist() if not name.endswith("/")}
        signed_files = {name for name in names if not name.endswith("/")}
        missing = sorted(original_files - signed_files)
        if missing:
            problems.append(f"Missing entries from the release IPA: {', '.join(missing[:5])}")
        allowed_new = {
            layout["profile_path"],
            layout["resources_path"],
        }
        unexpected = sorted(
            name
            for name in signed_files - original_files
            if name not in allowed_new and not name.startswith(prefix + "_CodeSignature/")
        )
        if unexpected:
            problems.append(f"Unexpected new entries in the signed IPA: {', '.join(unexpected[:5])}")
        changed_expected = {layout["info_path"], layout["binary_path"]}
        changed = sorted(
            name
            for name in (original_files & signed_files)
            if name != layout["info_path"]
            and original.read(name) != signed.read(name)
        )
        unexpected_changes = [name for name in changed if name not in changed_expected]
        if unexpected_changes:
            problems.append(
                "Other files changed during signing: " + ", ".join(unexpected_changes[:5])
            )

        if layout["resources_path"] not in names:
            problems.append("_CodeSignature/CodeResources is missing")
            resources_bytes = b""
        else:
            resources_bytes = signed.read(layout["resources_path"])
            try:
                resources = plistlib.loads(resources_bytes)
            except Exception:
                resources = None
            if not isinstance(resources, dict):
                problems.append("CodeResources is not a readable plist")
            else:
                files = resources.get("files") or {}
                files2 = resources.get("files2") or {}
                if not files2:
                    problems.append("CodeResources.files2 is empty")
                special = {
                    layout["binary_path"],
                    layout["info_path"],
                    layout["resources_path"],
                }
                for name in sorted(signed_files):
                    if not name.startswith(prefix) or name in special:
                        continue
                    relative = name[len(prefix) :]
                    if relative not in files and relative not in files2:
                        problems.append(f"CodeResources does not seal {relative}")
                hash_mismatches = []
                for relative, meta in files2.items():
                    entry_name = prefix + relative
                    if entry_name not in signed_files:
                        hash_mismatches.append(f"{relative} (missing)")
                        continue
                    data = signed.read(entry_name)
                    if isinstance(meta, dict):
                        stored2 = meta.get("hash2")
                        stored1 = meta.get("hash")
                        if isinstance(stored2, bytes) and stored2 != hashlib.sha256(data).digest():
                            hash_mismatches.append(relative)
                        elif isinstance(stored1, bytes) and stored1 != hashlib.sha1(data).digest():
                            hash_mismatches.append(relative)
                        elif "symlink" in meta:
                            continue
                    elif isinstance(meta, bytes):
                        if meta != hashlib.sha256(data).digest():
                            hash_mismatches.append(relative)
                for relative, stored in files.items():
                    entry_name = prefix + relative
                    if entry_name not in signed_files:
                        hash_mismatches.append(f"{relative} (missing)")
                        continue
                    if isinstance(stored, bytes):
                        if stored != hashlib.sha1(signed.read(entry_name)).digest():
                            hash_mismatches.append(relative)
                    elif isinstance(stored, dict) and isinstance(stored.get("hash"), bytes):
                        if stored["hash"] != hashlib.sha1(signed.read(entry_name)).digest():
                            hash_mismatches.append(relative)
                if hash_mismatches:
                    problems.append(
                        "CodeResources hashes do not match: "
                        + ", ".join(sorted(set(hash_mismatches))[:5])
                    )

        binary = signed.read(layout["binary_path"])
        if binary == original.read(layout["binary_path"]):
            problems.append("The app executable was not signed")
        problems.extend(
            verify_macho_signature(
                binary,
                work_dir,
                info_bytes,
                resources_bytes,
                target_bundle,
                team_id,
                expected_entitlements,
            )
        )

        executable_mode = (signed.getinfo(layout["binary_path"]).external_attr >> 16) & 0o777
        if executable_mode & 0o100 == 0:
            problems.append("The app executable lost its zip execute permission")

    return problems


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Get a development provisioning profile for the target iPhone and sign "
            "release/ios/FinanceHub-<version>.ipa."
        ),
        epilog=(
            "UDID order: --udid, FINANCEHUB_IOS_UDID, the connected iPhone, then the "
            "saved target in release/ios/signing-target.json. In WSL the script needs "
            "the xtool login and signing identity, plus the local anisette server "
            "(XTL_ANISETTE_URL, default http://127.0.0.1:6969)."
        ),
    )
    parser.add_argument("--root", default=os.getcwd(), help="repository root")
    parser.add_argument("--udid", help="iPhone UDID to include in the profile")
    parser.add_argument(
        "--device-name",
        help="name to use if the iPhone must be registered with Apple",
    )
    args = parser.parse_args()

    root = os.path.abspath(args.root)
    if not os.path.exists(os.path.join(root, "package.json")):
        fail(f"{root} is not the FinanceHub repository root.")
    try:
        version = json.loads(
            open(os.path.join(root, "package.json"), encoding="utf-8").read()
        )["version"]
    except (OSError, ValueError, KeyError) as exc:
        fail(f"Could not read package.json ({exc}).")

    step("Checking the release IPA")
    release_dir, ipa_path, unsigned_sha = check_release_ipa(root, version)
    print(f"  release/ios/FinanceHub-{version}.ipa matches its provenance")
    with zipfile.ZipFile(ipa_path) as archive:
        original_layout = ipa_layout(archive)
    base_bundle = original_layout["info"].get("CFBundleIdentifier")
    if not isinstance(base_bundle, str) or not base_bundle:
        fail("The release IPA Info.plist has no CFBundleIdentifier.")
    app_name = (
        original_layout["info"].get("CFBundleDisplayName")
        or original_layout["info"].get("CFBundleName")
        or "FinanceHub"
    )

    udid, udid_source, device_name, cache_path = resolve_target(
        root, args.udid, os.environ.get("FINANCEHUB_IOS_UDID"), args.device_name
    )
    print(f"  Target iPhone: {udid} ({udid_source})")

    data_dir = default_data_dir()
    token, adsid, team_id = load_xtool_login(data_dir)
    key_pem, certificate_der, cert_sha1 = load_identity(data_dir, team_id)
    target_bundle = (
        base_bundle if base_bundle.endswith(f".{team_id}") else f"{base_bundle}.{team_id}"
    )

    step(f"Getting a development profile for {udid}")
    uid, client_info, anisette = load_anisette(data_dir)
    ds = DeveloperServices(token, adsid, uid, client_info, anisette)
    print(f"  Apple team: {team_id}; bundle ID: {target_bundle}")

    teams_response = ds.call("listTeams.action")
    if not isinstance(teams_response, dict) or teams_response.get("resultCode") != 0:
        teams_response = ds.call("listTeams.action", use_srl=True)
    teams = ds.ok(teams_response, "list the Apple developer teams").get("teams") or []
    team = next(
        (item for item in teams if isinstance(item, dict) and item.get("teamId") == team_id),
        None,
    )
    if team is None:
        fail(f"Team {team_id} is not available for this xtool login.")

    devices_response = ds.ok(
        ds.call("ios/listDevices.action", {"teamId": team_id}), "list the registered iPhones"
    )
    devices = devices_response.get("devices") or []
    device = next(
        (
            item
            for item in devices
            if isinstance(item, dict)
            and str(item.get("deviceNumber", "")).upper() == udid
        ),
        None,
    )
    if device is None:
        print(f"  Registering {device_name} ({udid}) with Apple")
        attempts = [
            {
                "teamId": team_id,
                "deviceNumber": udid,
                "name": device_name,
                "DTDK_Platform": "ios",
            },
            {"teamId": team_id, "deviceNumber": udid, "name": device_name},
        ]
        last_response = None
        for params in attempts:
            response = ds.call("ios/addDevice.action", params)
            if isinstance(response, dict) and response.get("resultCode") == 0:
                last_response = None
                break
            last_response = response
        if last_response is not None:
            fail(f"Apple Developer Services could not register the iPhone: {describe_failure(last_response)}")
        devices_response = ds.ok(
            ds.call("ios/listDevices.action", {"teamId": team_id}),
            "list the registered iPhones",
        )
        devices = devices_response.get("devices") or []
        device = next(
            (
                item
                for item in devices
                if isinstance(item, dict)
                and str(item.get("deviceNumber", "")).upper() == udid
            ),
            None,
        )
        if device is None:
            fail("Apple accepted the iPhone registration but did not list the device.")
        print(f"  Registered: {device.get('name') or device_name} ({udid})")
    else:
        print(f"  Device: {device.get('name') or device_name} ({udid}) is registered")

    app_ids_response = ds.ok(
        ds.call("ios/listAppIds.action", {"teamId": team_id}), "list the App IDs"
    )
    app_ids = app_ids_response.get("appIds") or []
    app_id = next(
        (
            item
            for item in app_ids
            if isinstance(item, dict) and item.get("identifier") == target_bundle
        ),
        None,
    )
    if app_id is None:
        print(f"  Creating App ID {target_bundle}")
        attempts = [
            {"teamId": team_id, "identifier": target_bundle, "name": app_name},
            {
                "teamId": team_id,
                "identifier": target_bundle,
                "name": app_name,
                "DTDK_Platform": "ios",
            },
        ]
        last_response = None
        for params in attempts:
            response = ds.call("ios/addAppId.action", params)
            if isinstance(response, dict) and response.get("resultCode") == 0:
                last_response = None
                break
            last_response = response
        if last_response is not None:
            fail(f"Apple Developer Services could not create the App ID: {describe_failure(last_response)}")
        app_ids_response = ds.ok(
            ds.call("ios/listAppIds.action", {"teamId": team_id}), "list the App IDs"
        )
        app_ids = app_ids_response.get("appIds") or []
        app_id = next(
            (
                item
                for item in app_ids
                if isinstance(item, dict) and item.get("identifier") == target_bundle
            ),
            None,
        )
        if app_id is None:
            fail("Apple accepted the App ID but did not list it.")
    app_id_id = app_id.get("appIdId")
    if not app_id_id:
        fail("Apple returned an App ID without an appIdId.")
    print(f"  App ID: {app_id_id} ({target_bundle})")

    profile_data, profile = ensure_profile(
        ds, team_id, app_id_id, udid, target_bundle, cert_sha1
    )
    entitlements = profile.get("Entitlements") or {}
    profile_uuid = profile.get("UUID") or ""
    profile_name = profile.get("Name") or ""
    profile_expiry = aware_utc(profile["ExpirationDate"])
    days_left = (profile_expiry - now_utc()).total_seconds() / 86400
    print(f"  Profile: {profile_name}")
    print(f"  UUID {profile_uuid}; expires {iso_z(profile_expiry)} ({days_left:.1f} days left)")
    print(f"  Profile includes {udid} and the xtool certificate.")

    work_dir = tempfile.mkdtemp(prefix="financehub-ios-sign-")
    os.chmod(work_dir, 0o700)
    try:
        key_path = os.path.join(work_dir, "key.pem")
        cert_path = os.path.join(work_dir, "cert.pem")
        profile_path = os.path.join(work_dir, "profile.mobileprovision")
        entitlements_path = os.path.join(work_dir, "entitlements.plist")
        zsign_output = os.path.join(work_dir, "zsign-output.ipa")
        repacked_output = os.path.join(work_dir, "signed-repacked.ipa")
        with open(key_path, "w", encoding="utf-8") as stream:
            stream.write(key_pem)
        os.chmod(key_path, 0o600)
        with open(cert_path, "w", encoding="utf-8") as stream:
            stream.write(certificate_pem(certificate_der))
        with open(profile_path, "wb") as stream:
            stream.write(profile_data)
        with open(entitlements_path, "wb") as stream:
            stream.write(plistlib.dumps(entitlements, fmt=plistlib.FMT_XML))

        zsign = ensure_zsign()
        step("Signing the IPA with zsign")
        environment = os.environ.copy()
        environment["TMPDIR"] = work_dir
        sign = subprocess.run(
            [
                zsign,
                "-k",
                key_path,
                "-c",
                cert_path,
                "-m",
                profile_path,
                "-e",
                entitlements_path,
                "-b",
                target_bundle,
                "-o",
                zsign_output,
                ipa_path,
            ],
            env=environment,
            capture_output=True,
            text=True,
            timeout=180,
        )
        if sign.returncode != 0 or not os.path.isfile(zsign_output):
            tail = "\n".join((sign.stdout + sign.stderr).strip().splitlines()[-12:])
            fail(f"zsign could not sign the IPA:\n{tail}")
        print(f"  Signed bundle: {target_bundle}")

        step("Repacking and verifying the signed IPA")
        repack_ipa(ipa_path, zsign_output, repacked_output)
        problems = verify_signed_ipa(
            repacked_output,
            ipa_path,
            profile_data,
            team_id,
            target_bundle,
            entitlements,
            version,
            udid,
            cert_sha1,
            work_dir,
        )
        if problems:
            fail("The signed IPA failed verification:\n  - " + "\n  - ".join(problems))
        print("  ZIP integrity, Info.plist, profile, CodeResources and CMS signature: OK")

        signed_name = f"FinanceHub-{version}-signed.ipa"
        signed_path = os.path.join(release_dir, signed_name)
        sidecar_path = f"{signed_path}.json"
        signed_sha = sha256_file(repacked_output)
        signed_size = os.path.getsize(repacked_output)
        temporary_public = os.path.join(release_dir, f".{signed_name}.{os.getpid()}.tmp")
        try:
            shutil.copyfile(repacked_output, temporary_public)
            if sha256_file(temporary_public) != signed_sha:
                fail("The published signed IPA does not match the verified build.")
            os.replace(temporary_public, signed_path)
        finally:
            if os.path.exists(temporary_public):
                os.unlink(temporary_public)

        write_json_atomic(
            sidecar_path,
            {
                "version": version,
                "unsignedIpa": f"release/ios/FinanceHub-{version}.ipa",
                "unsignedSha256": unsigned_sha,
                "sha256": signed_sha,
                "bytes": signed_size,
                "bundleId": target_bundle,
                "profile": {
                    "name": profile_name,
                    "uuid": profile_uuid,
                    "appIdId": app_id_id,
                    "teamId": team_id,
                    "udid": udid,
                    "expiresAt": iso_z(profile_expiry),
                },
                "signedAt": iso_z(now_utc()),
            },
        )
        write_json_atomic(
            cache_path,
            {
                "udid": udid,
                "deviceName": device.get("name") or device_name,
                "updatedAt": iso_z(now_utc()),
            },
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

    print()
    print(f"Signed IPA: release/ios/{signed_name}")
    print(f"SHA-256: {signed_sha}")
    print(f"Bytes: {signed_size:,}")
    print(f"Provenance: release/ios/{signed_name}.json")
    print(f"Profile expires: {iso_z(profile_expiry)}")


if __name__ == "__main__":
    main()
