#!/usr/bin/env python3
"""Provision one scoped key for the explicitly selected disposable RustFS fixture.

Uses botocore only for signing, with explicit public test-fixture credentials.
Never uses a default AWS credential provider, prints response bodies or secrets,
or passes credentials to a subprocess. Does not start or stop containers.
"""

import datetime
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET

from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

logging.disable(logging.CRITICAL)
ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
STATE = ROOT / '.agents/tools/.state/rustfs'
KEY_FILE = STATE / 'mcp-credentials.json'
ENDPOINT = 'http://127.0.0.1:9000'
CONTAINER = 'unset-agent-rustfs-rustfs-1'
IMAGE = 'rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c'
DOCKER = '/opt/homebrew/bin/docker'
ACCOUNT_NAME = 'unset-agent-mcp-readonly'
KEY_NAMES = ('UNSET_RUSTFS_ACCESS_KEY_ID', 'UNSET_RUSTFS_SECRET_ACCESS_KEY')


class SetupError(Exception):
    """Only fixed, non-sensitive messages may be constructed with this type."""


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirects())


def signed_request(method, path, credentials, body=b'', content_type='application/json'):
    request = AWSRequest(method=method, url=ENDPOINT + path, data=body, headers={
        'Content-Type': content_type,
        'x-amz-content-sha256': hashlib.sha256(body).hexdigest(),
    })
    SigV4Auth(Credentials(*credentials), 's3', 'us-east-1').add_auth(request)
    outgoing = urllib.request.Request(
        request.url, data=body if method not in ('GET', 'HEAD') else None,
        method=method, headers=dict(request.headers.items()),
    )
    try:
        with OPENER.open(outgoing, timeout=15) as response:
            return response.status, response.read(1024 * 1024)
    except urllib.error.HTTPError as error:
        return error.code, error.read(1024 * 1024)


def check_target():
    template = ('{"image":{{json .Config.Image}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
                '"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
                '"ports":{{json .HostConfig.PortBindings}},"tmpfs":{{json .HostConfig.Tmpfs}},'
                '"read_only":{{json .HostConfig.ReadonlyRootfs}},"mounts":{{json .Mounts}},'
                '"health":{{json .State.Health.Status}}}')
    result = subprocess.run([DOCKER, 'inspect', CONTAINER, '--format', template],
                            capture_output=True, check=False, text=True)
    if result.returncode:
        raise SetupError('The dedicated RustFS fixture is not available.')
    target = json.loads(result.stdout)
    expected_ports = {'9000/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '9000'}]}
    if not (target['image'] == IMAGE and target['project'] == 'unset-agent-rustfs'
            and target['service'] == 'rustfs' and target['ports'] == expected_ports
            and '/data' in target['tmpfs'] and '/tmp' in target['tmpfs']
            and target['read_only'] and target['health'] == 'healthy'
            and all(m['Type'] != 'volume' for m in target['mounts'])):
        raise SetupError('The dedicated RustFS target does not match the reviewed disposable fixture.')
    ignored = subprocess.run(['git', 'check-ignore', '--quiet', str(KEY_FILE.relative_to(ROOT))],
                             cwd=ROOT, capture_output=True, check=False)
    if ignored.returncode:
        raise SetupError('Credential destination is not ignored by Git.')
    # Read only the committed public test fixture, never deployment secret files or environment values.
    compose = (ROOT / 'compose.yaml').read_text()
    credentials = []
    for name in ('RUSTFS_ACCESS_KEY', 'RUSTFS_SECRET_KEY'):
        match = re.search(r'^      ' + name + r': ([A-Za-z0-9-]+)$', compose, re.MULTILINE)
        if not match or not match[1].startswith('local-only-rustfs-'):
            raise SetupError('Public disposable-fixture credential fields changed; review before provisioning.')
        credentials.append(match[1])
    return tuple(credentials)


def xml_error(data):
    try:
        return ET.fromstring(data).findtext('Code')
    except ET.ParseError:
        return None


def require_status(actual, expected, message):
    if actual != expected:
        raise SetupError(message)


def validate_permissions(admin, account):
    checks = {}
    status, _ = signed_request('GET', '/check?location', account)
    require_status(status, 200, 'Bucket-location read check failed.')
    checks['bucket_location'] = 'allowed'
    status, _ = signed_request('GET', '/check?list-type=2&max-keys=0', account)
    require_status(status, 200, 'Bucket-list permission check failed.')
    checks['list_check_bucket'] = 'allowed; max-keys=0'
    status, data = signed_request('GET', '/', account)
    if status == 200:
        tree = ET.fromstring(data)
        names = [node.text for node in tree.findall('.//{*}Bucket/{*}Name')]
        if names != ['check']:
            raise SetupError('Bucket discovery returned an unexpected scope.')
        checks['list_buckets'] = 'allowed; only check returned without a global ListAllMyBuckets grant'
    elif status == 403:
        checks['list_buckets'] = 'denied; disable the MCP list_buckets tool rather than widening scope'
    else:
        raise SetupError('Bucket-discovery check returned an unexpected status.')
    # Only a newly created, uniquely named synthetic object is ever read.
    key = '__unset_mcp_read_probe_' + uuid.uuid4().hex + '.txt'
    path = '/check/' + key
    payload = b'Unset disposable RustFS MCP permission fixture.\n'
    status, _ = signed_request('PUT', path, admin, payload, 'text/plain')
    require_status(status, 200, 'Could not create the isolated synthetic read fixture.')
    try:
        status, body = signed_request('GET', path, account)
        if status != 200 or body != payload:
            raise SetupError('Scoped synthetic object read failed.')
        checks['get_synthetic_object'] = 'allowed; content matched in memory'
        status, body = signed_request('PUT', path, account, b'write must be denied', 'text/plain')
        if status != 403 or xml_error(body) != 'AccessDenied':
            raise SetupError('Write permission was not denied; credential must not be activated.')
        checks['put_object'] = 'denied; HTTP403 AccessDenied'
    finally:
        status, _ = signed_request('DELETE', path, admin)
        require_status(status, 204, 'Synthetic fixture cleanup failed.')
    checks['synthetic_cleanup'] = 'deleted with fixture admin; no application object read'
    status, body = signed_request('GET', '/rustfs/admin/v3/list-users', account)
    if status != 403 or xml_error(body) != 'AccessDenied':
        raise SetupError('Administrative access was not denied; credential must not be activated.')
    checks['admin_list_users'] = 'denied; HTTP403 AccessDenied'
    return checks


def persist_pair(pair):
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if STATE.is_symlink():
        raise SetupError('Credential parent must be a real directory.')
    os.chmod(STATE, 0o700)
    descriptor = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'w') as output:
        json.dump(dict(zip(KEY_NAMES, pair)), output, indent=2)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())


def main():
    if len(sys.argv) != 1:
        raise SetupError('This fixed-target helper accepts no command-line credentials or other arguments.')
    admin = check_target()
    if KEY_FILE.exists() or KEY_FILE.is_symlink():
        raise SetupError('Credential file already exists; this helper will not overwrite or rotate it.')
    policy_bytes = (HERE / 'read-only-policy.json').read_bytes()
    policy = json.loads(policy_bytes)
    pair = ('UNSETMCP' + secrets.token_hex(10).upper(), secrets.token_urlsafe(36))
    payload = json.dumps({'accessKey': pair[0], 'secretKey': pair[1],
                          'policy': policy, 'name': ACCOUNT_NAME,
                          'description': 'Read/list only for the local disposable check bucket'}).encode()
    created = False
    persisted = False
    try:
        status, body = signed_request('PUT', '/rustfs/admin/v3/add-service-accounts', admin, payload)
        require_status(status, 200, 'Scoped service-account creation failed; response body suppressed.')
        created = True
        returned = json.loads(body).get('credentials', {})
        if returned.get('accessKey') != pair[0] or returned.get('secretKey') != pair[1]:
            raise SetupError('Service-account creation returned an unexpected credential response.')
        checks = validate_permissions(admin, pair)
        persist_pair(pair)
        persisted = True
        summary = {
            'verified_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'endpoint': ENDPOINT, 'bucket': 'check', 'compose_project': 'unset-agent-rustfs',
            'container': CONTAINER, 'image': IMAGE, 'service_account_name': ACCOUNT_NAME,
            'policy_sha256': hashlib.sha256(policy_bytes).hexdigest(),
            'credential_file': str(KEY_FILE.relative_to(ROOT)),
            'credential_file_mode': oct(stat.S_IMODE(KEY_FILE.stat().st_mode)),
            'credential_directory_mode': oct(stat.S_IMODE(STATE.stat().st_mode)),
            'checks': checks,
            'lifetime': 'Fixture data and IAM state live in tmpfs; restart/recreation requires reprovisioning.',
        }
        report = STATE / 'verification.json'
        report.write_text(json.dumps(summary, indent=2) + '\n')
        os.chmod(report, 0o600)
        print(json.dumps(summary, indent=2))
    except Exception:
        if created and not persisted:
            signed_request('DELETE', '/rustfs/admin/v3/delete-service-accounts?accessKey=' + pair[0], admin)
        raise


if __name__ == '__main__':
    try:
        main()
    except SetupError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        # SDK/transport exceptions may contain signed headers, credential-bearing URLs or bodies.
        print('RustFS provisioning failed; sensitive exception details were suppressed.', file=sys.stderr)
        raise SystemExit(1)
