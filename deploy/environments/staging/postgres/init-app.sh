#!/usr/bin/env bash
# Runs only during the official Postgres image's initialization of an empty volume.
# The role matches the migrator contract in packages/db/src/test-database.ts.
# The password is read from the secret file inside this process. It is not a process argument or an
# environment variable, and SQL receives only the SCRAM verifier from scram_verifier below.
set -euo pipefail

# scram-verifier-begin
# packages/db/src/roles.test.ts runs this block.
# The init image does not run packages/db, so this repeats scramVerifier() in
# packages/db/src/roles.ts. Format it emits, which PostgreSQL stores as-is
# (https://www.postgresql.org/docs/18/sql-createrole.html, PASSWORD; RFC 5802 section 3, RFC 7677):
#   SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>
# Init passes only the secret file: 16 random salt bytes and PostgreSQL 18's default 4096 iterations.
# A Base64 salt and an iteration count are optional arguments so the test can replay the RFC vector.
scram_verifier() {
  local secret_file=$1
  local salt_b64=${2-}
  local iterations=${3-}
  perl - "$secret_file" "$salt_b64" "$iterations" <<'PERL'
use strict;
use warnings;
use Digest::SHA qw(hmac_sha256 sha256);
use MIME::Base64 qw(decode_base64 encode_base64);

# scramVerifier() in packages/db/src/roles.ts. The password is read from the
# file named by argv; it is never printed and never itself an argument.
my ($path, $salt_b64, $iterations) = @ARGV;
die "secret unreadable\n" unless defined $path && $path ne "";
$iterations = 4096 if !defined $iterations || $iterations eq "";
die "bad iterations\n" unless $iterations =~ m{\A[1-9][0-9]*\z} && $iterations <= 1000000;

open my $in, "<:raw", $path or die "secret unreadable\n";
my $password = do { local $/; <$in> };
close $in;
die "secret unreadable\n" unless defined $password;
# Secret files end in a newline. That newline is not part of the password.
$password =~ s/\n+\z//;
die "secret empty\n" if $password eq "";
# Printable ASCII, which SASLprep leaves unchanged, so the server derives the same keys.
die "secret not ascii\n" if $password !~ m{\A[\x20-\x7e]+\z};

my $salt;
if (defined $salt_b64 && $salt_b64 ne "") {
  $salt = decode_base64($salt_b64);
  die "bad salt\n" unless length($salt) == 16;
} else {
  open my $random, "<:raw", "/dev/urandom" or die "urandom unreadable\n";
  my $got = read $random, $salt, 16;
  close $random;
  die "urandom short\n" unless defined $got && $got == 16;
}

# PBKDF2-HMAC-SHA256 (RFC 8018), then Client Key / StoredKey / Server Key (RFC 5802).
sub pbkdf2_hmac_sha256 {
  my ($pass, $salt_bytes, $rounds, $length) = @_;
  my $blocks = int(($length + 31) / 32);
  my $out = "";
  for my $block (1 .. $blocks) {
    my $u = hmac_sha256($salt_bytes . pack("N", $block), $pass);
    my $t = $u;
    for (my $round = 2; $round <= $rounds; $round++) {
      $u = hmac_sha256($u, $pass);
      $t ^= $u;
    }
    $out .= $t;
  }
  return substr($out, 0, $length);
}

my $salted = pbkdf2_hmac_sha256($password, $salt, $iterations, 32);
my $stored = sha256(hmac_sha256("Client Key", $salted));
my $server = hmac_sha256("Server Key", $salted);
my $verifier = "SCRAM-SHA-256\$$iterations:" . encode_base64($salt, "") . "\$" . encode_base64($stored, "") . ":" . encode_base64($server, "");
# VERIFIER in packages/db/src/roles.ts.
die "bad verifier\n" unless $verifier =~ m{\ASCRAM-SHA-256\$\d+:[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=\z};
print $verifier, "\n";
PERL
}

# Letters, digits, and the verifier's + / = : $ - only, and the SCRAM-SHA-256$ prefix.
# Keeps the value safe to place in one single-quoted SQL literal.
verifier_is_safe() {
  local verifier=$1
  local rest=${verifier//[A-Za-z0-9+\/=:$ -]/}
  [[ -z $rest ]] || return 1
  [[ $verifier == SCRAM-SHA-256\$* ]] || return 1
  return 0
}
# scram-verifier-end

main() {
  local secret=$1
  local verifier
  verifier=$(scram_verifier "$secret") || exit 1
  verifier_is_safe "$verifier" || {
    echo "postgres init: scram verifier refused" >&2
    exit 1
  }
  psql -X -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<SQL
CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}';
-- Every login may take any advisory lock and store large objects until the superuser takes that back, which counts for one database and those
-- made from it. So it is done in the template first, and no other login enters the server's own databases
-- (packages/db/src/public-rights.ts, which has a test on this text).
\connect template1
REVOKE EXECUTE ON FUNCTION pg_advisory_lock(bigint), pg_advisory_lock(integer, integer),
  pg_advisory_lock_shared(bigint), pg_advisory_lock_shared(integer, integer), pg_advisory_xact_lock(bigint),
  pg_advisory_xact_lock(integer, integer), pg_advisory_xact_lock_shared(bigint),
  pg_advisory_xact_lock_shared(integer, integer), pg_try_advisory_lock(bigint),
  pg_try_advisory_lock(integer, integer), pg_try_advisory_lock_shared(bigint),
  pg_try_advisory_lock_shared(integer, integer), pg_try_advisory_xact_lock(bigint),
  pg_try_advisory_xact_lock(integer, integer), pg_try_advisory_xact_lock_shared(bigint),
  pg_try_advisory_xact_lock_shared(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_try_advisory_lock(bigint), pg_advisory_xact_lock(bigint),
  pg_advisory_xact_lock(integer, integer), pg_advisory_xact_lock_shared(integer, integer),
  pg_try_advisory_xact_lock(bigint) TO migrator WITH GRANT OPTION;
REVOKE EXECUTE ON FUNCTION lo_close(integer), lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea),
  lo_get(oid), lo_get(oid, bigint, integer), lo_lseek(integer, integer, integer),
  lo_lseek64(integer, bigint, integer), lo_open(oid, integer), lo_put(oid, bigint, bytea), lo_tell(integer),
  lo_tell64(integer), lo_truncate(integer, integer), lo_truncate64(integer, bigint), lo_unlink(oid),
  loread(integer, integer), lowrite(integer, bytea) FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
\connect postgres
CREATE DATABASE unset OWNER migrator;
REVOKE ALL ON DATABASE unset FROM PUBLIC;
SQL
}

main /run/secrets/pg_migrator_password
