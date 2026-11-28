#!/usr/bin/env bash
# OpenFGA's own database and its own login role, which owns only that database (Alex, 2026-11-25: OpenFGA keeps
# its data in Postgres, in its own database with its own least-privilege role). The password is read from the
# secret file inside this process. It is not a process argument or an environment variable, and SQL receives
# only the SCRAM verifier from scram_verifier below.
set -euo pipefail

# scram-verifier-begin
# Same block in both Postgres init scripts (10-openfga.sh and init-app.sh). The role-password test compares them.
# The init image does not run the API, so this repeats scramVerifier() in
# apps/api/src/adapters/postgres/roles.ts. Format it emits, which PostgreSQL stores as-is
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

# scramVerifier() in apps/api/src/adapters/postgres/roles.ts. The password is read from the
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
# VERIFIER in apps/api/src/adapters/postgres/roles.ts.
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
CREATE ROLE openfga LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}';
CREATE DATABASE openfga OWNER openfga;
REVOKE ALL ON DATABASE openfga FROM PUBLIC;
SQL
}

main /run/secrets/openfga_db_password
