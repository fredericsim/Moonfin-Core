const { test } = require('node:test');
const assert = require('node:assert/strict');
const { playbackHealth } = require('../../web/tv/core.js');

function sample(health, now, overrides = {}) {
  return health.sample({ now, position: now / 1000, duration: 180, playing: true,
    buffering: false, seeking: false, hasData: true, frameDrift: null, ...overrides });
}

test('healthy playback works with or without frame timing', () => {
  for (const frameDrift of [null, 0, -0.04, 0.2]) {
    const health = playbackHealth();
    for (let now = 0; now < 120000; now += 1000) assert.equal(sample(health, now, { frameDrift }), null);
  }
});

for (const frameDrift of [-0.7, 0.7]) {
  test(`sustained frame drift (${frameDrift}s) needs startup grace and four seconds of evidence`, () => {
    const health = playbackHealth();
    for (let now = 0; now < 9000; now += 1000) assert.equal(sample(health, now, { frameDrift }), null);
    assert.equal(sample(health, 9000, { frameDrift }), 'frame-clock-drift');
  });
}

test('brief or alternating drift cannot trigger recovery', () => {
  const health = playbackHealth();
  for (let now = 0; now < 60000; now += 1000) {
    assert.equal(sample(health, now, { frameDrift: now % 4000 < 2000 ? 0.8 : -0.8 }), null);
  }
});

test('missing frame observations clear pending drift evidence', () => {
  const health = playbackHealth();
  for (let now = 0; now < 9000; now += 1000) assert.equal(sample(health, now, { frameDrift: 0.8 }), null);
  assert.equal(sample(health, 9000), null);
  for (let now = 10000; now < 14000; now += 1000) assert.equal(sample(health, now, { frameDrift: 0.8 }), null);
  assert.equal(sample(health, 14000, { frameDrift: 0.8 }), 'frame-clock-drift');
});

test('stalled clock with data triggers after eight seconds', () => {
  const health = playbackHealth();
  for (let now = 0; now < 8000; now += 1000) assert.equal(sample(health, now, { position: 12 }), null);
  assert.equal(sample(health, 8000, { position: 12 }), 'stalled-playback');
});

test('slow clock movement is progress and an empty buffer cannot trigger a reset', () => {
  for (const advancing of [false, true]) {
    const health = playbackHealth();
    for (let now = 0; now < 60000; now += 1000) {
      assert.equal(sample(health, now, { position: advancing ? now / 2000 : 12, hasData: advancing }), null);
    }
  }
});

for (const inactive of [{ playing: false }, { buffering: true }, { seeking: true }]) {
  test(`${Object.keys(inactive)[0]} clears fault evidence and earns a fresh grace period`, () => {
    const health = playbackHealth();
    for (let now = 0; now < 8000; now += 1000) assert.equal(sample(health, now, { position: 12, frameDrift: 0.8 }), null);
    assert.equal(sample(health, 8000, { position: 12, frameDrift: 0.8, ...inactive }), null);
    for (let now = 9000; now < 17000; now += 1000) assert.equal(sample(health, now, { position: 12, frameDrift: 0.8 }), null);
    assert.equal(sample(health, 17000, { position: 12, frameDrift: 0.8 }), 'stalled-playback');
  });
}

test('suspended timers, backward clocks, seeks and explicit resets discard old observations', () => {
  for (const interrupt of ['suspend', 'clock', 'seek', 'reset']) {
    const health = playbackHealth();
    for (let now = 0; now < 8000; now += 1000) assert.equal(sample(health, now, { position: 12 }), null);
    if (interrupt === 'reset') health.reset();
    const now = interrupt === 'suspend' ? 60000 : interrupt === 'clock' ? 1000 : 8000;
    const position = interrupt === 'seek' ? 45 : 12;
    assert.equal(sample(health, now, { position }), null);
    assert.equal(sample(health, now + 1000, { position }), null);
  }
});

test('invalid samples and the end of a title cannot trigger a recovery loop', () => {
  for (const overrides of [{ position: NaN }, { now: Infinity }, { position: 179 }]) {
    const health = playbackHealth();
    for (let now = 0; now < 60000; now += 1000) assert.equal(sample(health, now, overrides), null);
  }
});
