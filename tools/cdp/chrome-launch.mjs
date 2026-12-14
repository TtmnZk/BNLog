import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = path.join(os.tmpdir(), 'bnlog-cdp-profile');
const child = spawn(exe, [
  '--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--window-size=1600,1000', 'about:blank',
], { stdio: 'ignore' });
console.log('chrome pid', child.pid);
setInterval(() => {}, 1 << 30);
