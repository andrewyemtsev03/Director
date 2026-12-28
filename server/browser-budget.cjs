const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { randomUUID } = require('node:crypto');

function gpuLoad() {
  try {
    const exe = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'nvidia-smi.exe') : 'nvidia-smi';
    const output = cp.execFileSync(exe, ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
      { windowsHide: true, encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const values = output.split(/\r?\n/);
    if (values.every((x) => /^\d+$/.test(x) && +x <= 100)) return Math.max(...values.map(Number));
  } catch {}
  return null;
}

function checkBenchmark(turn, sample = gpuLoad) {
  const load = sample();
  const allowed = load !== null && load <= 20;
  const note = 'Benchmark ' + (allowed ? 'admitted' : 'deferred') + ' — pre-test GPU load ' + (load === null ? 'unknown' : load + '%');
  fs.appendFileSync(path.join(turn, 'gpu'), note + '\n');
  if (!allowed) throw new Error(note + '. Retry when GPU load is known and at most 20%.');
}

function watch(turn, child, launch, idle = 60000) {
  const lock = path.join(path.dirname(turn), '.browser-active');
  const live = path.join(turn, 'live');
  const stop = path.join(turn, 'stop');
  const id = randomUUID();
  let record = id + ':' + process.pid + ':0';
  try { fs.writeFileSync(lock, record, { flag: 'wx' }); }
  catch (e) {
    if (e.code === 'EEXIST') throw new Error('Director allows one test browser per agent. Close the existing browser first.');
    throw e;
  }

  let timer, last = Date.now(), closed = false;
  function touch() { last = Date.now(); }
  function terminate() {
    if (!child.pid || child.exitCode != null || child.signalCode != null) return;
    if (process.platform === 'win32') {
      cp.spawnSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore', timeout: 3000 });
    } else child.kill('SIGKILL');
  }
  function release() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    process.off('exit', terminate);
    process.off('director:test-active', touch);
    try { if (fs.readFileSync(lock, 'utf8') === record) fs.unlinkSync(lock); } catch {}
  }
  try {
    if (!fs.existsSync(live)) throw new Error('Director test turn has ended.');
    if (process.env.DIRECTOR_BENCHMARK === '1') checkBenchmark(turn);
    if (!fs.existsSync(live)) throw new Error('Director test turn has ended.');
    const result = launch();
    if (!child.pid) { release(); return result; }
    child.once('exit', release);
    process.once('exit', terminate);
    record = id + ':' + process.pid + ':' + child.pid;
    fs.writeFileSync(lock, record);
    process.on('director:test-active', touch);
    // Only outbound automation commands count. Frames from an unattended
    // render loop must never keep a browser alive.
    const pipe = child.stdio?.[3];
    if (pipe?.write) {
      const write = pipe.write;
      pipe.write = function (...args) { touch(); return write.apply(this, args); };
    }
    timer = setInterval(() => {
      let interrupted = false;
      try { interrupted = fs.readFileSync(stop, 'utf8').split(':')[0] === id; } catch {}
      if (interrupted || !fs.existsSync(live) || Date.now() - last >= idle) terminate();
    }, 500).unref();
    return result;
  } catch (e) { terminate(); release(); throw e; }
}

module.exports = { watch, checkBenchmark };
