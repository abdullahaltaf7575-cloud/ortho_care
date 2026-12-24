#!/usr/bin/env node
/* ==========================================================================
   Create / replace the single administrator account.

   Usage:   npm run set-admin
            (prompts for username + password without echoing it)

   The password is hashed locally with scrypt and only the salted hash is
   stored in the server-side database (data/site.db). Nothing is ever sent
   anywhere. Previous accounts and all active sessions are invalidated.
   ========================================================================== */
import readline from 'node:readline';
import { getDb, replaceAdmin, countAdmins } from '../lib/db.mjs';
import { hashPassword, PASSWORD_MIN_LENGTH } from '../lib/auth.mjs';

const USERNAME_RE = /^[A-Za-z0-9._@-]{3,40}$/;

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

/** Read password without echoing it to the terminal. Works on Windows PowerShell. */
function askPassword(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      return reject(new Error('No interactive terminal for password prompt.'));
    }
    process.stdout.write(question);
    let input = '';
    const onData = (chunk) => {
      const char = chunk.toString();
      // Enter / newline
      if (char === '\r' || char === '\n') {
        process.stdout.write('\n');
        cleanup();
        resolve(input);
        return;
      }
      // Ctrl+C
      if (char === '\u0003') {
        cleanup();
        process.exit();
      }
      // Backspace / delete
      if (char === '\u0008' || char === '\u007f') {
        if (input.length > 0) {
          input = input.slice(0, -1);
          process.stdout.write('\b \b');
        }
        return;
      }
      // Ignore control characters
      if (char.length === 1 && char < ' ') return;
      input += char;
      process.stdout.write('*');
    };
    function cleanup() {
      process.stdin.setRawMode(false);
      process.stdin.removeListener('data', onData);
    }
    process.stdin.resume();
    process.stdin.setRawMode(true);
    process.stdin.on('data', onData);
  });
}

function validateUsername(raw) {
  const username = String(raw || '').trim();
  if (!USERNAME_RE.test(username)) {
    throw new Error('Username must be 3-40 characters: letters, digits, dot, underscore, @ or hyphen only.');
  }
  return username;
}

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password must be at least ${PASSWORD_MIN_LENGTH} characters long (use a long passphrase).`);
  }
  if (pw.length > 200) throw new Error('Password must be 200 characters or fewer.');
  if (pw.trim().length === 0) throw new Error('Password cannot be blank.');
  return pw;
}

async function main() {
  getDb(); // ensure schema exists
  const nonInteractive = process.env.ADMIN_SETUP_USERNAME || process.env.ADMIN_SETUP_PASSWORD;

  let username;
  let password;

  if (nonInteractive) {
    // Non-interactive mode (automation / recovery). Values come from the
    // environment of THIS shell only and are never written to disk in clear.
    username = validateUsername(process.env.ADMIN_SETUP_USERNAME);
    password = validatePassword(process.env.ADMIN_SETUP_PASSWORD);
  } else {
    console.log('Dr. Sadaqat Ali — Admin account setup');
    console.log('----------------------------------------');
    if (countAdmins() > 0) console.log('An admin account already exists; it will be replaced and sessions signed out.');
    console.log('Password must be at least ' + PASSWORD_MIN_LENGTH + ' characters. Nothing is sent over the network.\n');
    username = validateUsername(await ask('Admin username: '));
    password = validatePassword(await askPassword('Admin password (hidden): '));
    const again = await askPassword('Repeat password (hidden): ');
    if (again !== password) throw new Error('Passwords do not match. Nothing was changed.');
  }

  const hash = await hashPassword(password);
  replaceAdmin(username, hash);
  console.log(`\nDone. Admin account "${username}" is ready. Sign in at http://localhost:${process.env.PORT || 3000}/admin`);
  console.log('Only the salted scrypt hash was stored (data/site.db). Any previous sessions were signed out.');
}

main().catch((err) => {
  console.error('\nError: ' + err.message);
  process.exit(1);
});
