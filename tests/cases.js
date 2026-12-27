'use strict';
(async () => {
  const results = [];
  let nextId = 1000;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async check => { for (let i = 0; i < 200 && !check(); i += 1) await wait(10); };
  const $ = selector => document.querySelector(selector);
  const click = action => $(`#hkmcq-panel [data-action="${action}"]`).click();
  const attack = (name, chain, secondsAgo = 5) => ({
    id: ++nextId, attacker: { id: 1, name }, chain, result: 'Hospitalized',
    ended: Math.floor(Date.now() / 1000) - secondsAgo
  });
  const names = () => T.state.roster.map(p => p.name).join(' ');
  const hits = () => T.state.roster.map(p => `${p.name}:${p.hits}`).join(' ');
  const pending = () => T.state.api.pendingHits.length;
  const equal = (actual, expected, label = 'value') => {
    if (actual !== expected) throw new Error(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };
  const type = (selector, value) => {
    $(selector).value = value;
    $(selector).dispatchEvent(new Event('input', { bubbles: true }));
  };
  function setup(mode, { roster = ['Al', 'Bo', 'Cy'], tab = null, api = {} } = {}) {
    T.state = T.migrateState({ roster, setupOpen: !!tab, settingsTab: tab || 'roster', api: { mode, baselineReady: true, ...api } });
    T.history = [];
    Object.assign(A, { attacks: [], errors: {}, key: 'test-key', chain: { id: 0, current: 0, max: 10, timeout: 0 } });
    T.maintainApiLeadership({ forceRenew: true });
    T.renderApp();
  }
  const land = async (...attacks) => { A.attacks = [...attacks, ...A.attacks]; await T.pollAttacks(); };
  async function test(name, run) {
    try { await run(); results.push({ name }); }
    catch (error) { results.push({ name, error: error.message }); }
  }
  await until(() => window.T);

  // ---- Everyday behavior ----
  await test('Manual: DONE, SKIP and UNDO', () => {
    setup('manual');
    click('done'); equal(hits(), 'Bo:0 Cy:0 Al:1'); equal(T.nextHitNumber(), 2);
    click('skip'); equal(names(), 'Cy Al Bo');
    click('undo'); click('undo'); equal(hits(), 'Al:0 Bo:0 Cy:0'); equal(T.nextHitNumber(), 1);
  });
  await test('Auto: in-order hits advance once each', async () => {
    setup('auto');
    await land(attack('Al', 12, 9), attack('Bo', 13, 5)); await T.pollAttacks();
    equal(hits(), 'Cy:0 Al:1 Bo:1'); equal(T.nextHitNumber(), 14); equal(pending(), 0);
  });
  await test('Auto: undo is not reapplied by the next check', async () => {
    setup('auto');
    await land(attack('Al', 12)); click('undo'); await T.pollAttacks();
    equal(hits(), 'Al:0 Bo:0 Cy:0'); equal(T.nextHitNumber(), 13); equal(pending(), 0); equal(T.state.ledger[0].action, 'undone');
  });
  await test('Auto: out-of-order hit waits for review', async () => {
    setup('auto');
    await land(attack('Bo', 12));
    equal(names(), 'Al Bo Cy'); equal(pending(), 1); equal(T.state.api.pendingHits[0].kind, 'outoforder');
  });
  await test('Assisted: ignore leaves the queue alone', async () => {
    setup('assisted');
    await land(attack('Al', 12)); click('ignorePending');
    equal(hits(), 'Al:0 Bo:0 Cy:0'); equal(pending(), 0);
  });
  await test('Losses and interrupted attacks are not chain hits, including chain null', async () => {
    setup('auto');
    await land(attack('Al', 0), attack('Al', null), { ...attack('Al', 12), is_interrupted: true });
    equal(hits(), 'Al:0 Bo:0 Cy:0'); equal(pending(), 0);
  });
  await test('Full backlog pauses without losing the hit', async () => {
    setup('assisted', { api: { pendingHits: Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, attacker: 'Bo', chain: i + 1, ended: 1 })) } });
    await land(attack('Al', 201));
    equal(T.state.api.paused, true); equal(pending(), 200);
    click('ignoreAllPending'); T.state.api.paused = false; await T.pollAttacks(); equal(pending(), 1);
  });
  await test('A chain ending resets to hit 1', async () => {
    setup('auto', { api: { chainId: 5, chainCurrent: 50 } });
    await T.pollChain(); equal(T.nextHitNumber(), 1);
  });
  await test('Changes in one tab reach another', async () => {
    setup('manual'); T.saveNow();
    const frame = document.createElement('iframe');
    frame.src = '/second-tab';
    document.body.append(frame);
    await until(() => frame.contentWindow.T);
    const other = () => frame.contentWindow.T.state.roster.map(p => p.name).join(' ');
    equal(other(), 'Al Bo Cy', 'on load');
    click('skip'); await until(() => other() === 'Bo Cy Al'); equal(other(), 'Bo Cy Al', 'sent');
    await wait(5);
    frame.contentDocument.querySelector('[data-action="skip"]').click();
    await until(() => names() === 'Cy Al Bo'); equal(names(), 'Cy Al Bo', 'received');
    frame.remove();
  });

  // ---- Bugs fixed in v2.5.15 ----
  await test('1a. A missed hit from an old chain does not change the hit number', async () => {
    setup('auto');
    A.chain = { id: 2, current: 12, max: 25, timeout: 250 };
    await T.pollChain(); await land(attack('Zed', 200, 7200), attack('Al', 12));
    equal(T.nextHitNumber(), 13); equal(pending(), 1);
    if (T.remainingChainSeconds() < 200) throw new Error('chain clock went backward');
  });
  await test('1b. A number already stuck too high recovers', async () => {
    setup('auto', { api: { chainId: 2, chainCurrent: 200 } });
    A.chain = { id: 2, current: 14, max: 25, timeout: 250 };
    await T.pollChain(); equal(T.nextHitNumber(), 15);
  });
  await test('1c. Lagging chain data does not undo a hit just seen', async () => {
    setup('auto', { api: { chainId: 2, chainCurrent: 14 } });
    await land(attack('Al', 15)); A.chain = { id: 2, current: 14, max: 25, timeout: 250 };
    await T.pollChain(); equal(T.nextHitNumber(), 16);
  });
  await test('2. A new chain keeps hits waiting for review', async () => {
    setup('assisted', { api: { chainId: 1, chainCurrent: 9 } });
    await land(attack('Al', 9)); A.chain = { id: 77, current: 10, max: 25, timeout: 290 };
    await T.pollChain(); equal(pending(), 1);
  });
  await test('3. An unknown player with two hits is added once', async () => {
    setup('assisted');
    await land(attack('Zed', 12, 9), attack('Zed', 13));
    click('confirmPending'); click('confirmPending'); equal(hits(), 'Al:0 Bo:0 Cy:0 Zed:2');
  });
  await test('3b. Duplicates saved by older versions are merged', () => {
    setup('manual', { roster: [{ name: 'Al', hits: 1 }, { name: 'Zed', hits: 1 }, { name: 'zed', hits: 2 }] });
    equal(hits(), 'Al:1 Zed:3');
  });
  await test('4. A removed player is offered as ADD & RECORD, not lost', async () => {
    setup('assisted');
    await land(attack('Bo', 12)); document.querySelectorAll('[data-action="remove"]')[1].click();
    equal($('[data-action="confirmPending"]').textContent, 'ADD & RECORD');
    click('confirmPending'); equal(hits(), 'Al:0 Cy:0 Bo:1');
  });
  const editDuringHit = async (text, hitters = ['Al']) => {
    setup('auto', { tab: 'roster' });
    type('#hkmcq-roster-editor', text);
    for (const [i, name] of hitters.entries()) await land(attack(name, 12 + i, 9 - i));
    equal($('#hkmcq-roster-editor').value, text, 'editor text'); click('saveRoster');
    return names();
  };
  await test('5. Roster edits keep rotations made meanwhile', async () => {
    equal(await editDuringHit('Al\nBo\nCy\nDee'), 'Bo Cy Al Dee', 'add at end');
    equal(await editDuringHit('Dee\nAl\nBo\nCy'), 'Dee Bo Cy Al', 'add at top');
    equal(await editDuringHit('Al\nBo\nDee\nCy'), 'Bo Dee Cy Al', 'add in middle');
    equal(await editDuringHit('Al\nCy'), 'Cy Al', 'remove');
    equal(await editDuringHit('Cy\nAl\nBo'), 'Cy Bo Al', 'reorder');
    equal(await editDuringHit('Al\nCy\nBo', ['Al', 'Bo']), 'Cy Al Bo', 'reorder, two hits');
    equal(await editDuringHit('Cy\nBo\nAl', []), 'Cy Bo Al', 'reorder, no hits');
    equal(await editDuringHit('', []), '', 'clear');
  });
  await test('6. Dragging moves the player being dragged', async () => {
    for (const [hitter, expected] of [[null, 'Al Cy Bo'], ['Al', 'Cy Bo Al']]) {
      setup('auto');
      const fire = (kind, target, x = 0, y = 0) => target.dispatchEvent(new PointerEvent(kind,
        { bubbles: true, pointerId: 5, button: 0, clientX: x, clientY: y }));
      fire('pointerdown', $('[data-drag-index="1"]'));
      if (hitter) await land(attack(hitter, 12));
      const row = document.querySelectorAll('#hkmcq-panel .row')[2].getBoundingClientRect();
      fire('pointermove', document.body, row.x + 60, row.y + 10);
      fire('pointerup', document.body, row.x + 60, row.y + 10);
      equal(names(), expected, hitter ? 'with a hit' : 'no hit');
      equal([...document.querySelectorAll('#hkmcq-panel .row')].map(r => r.querySelector('.name').title).join(' '), expected, 'shown');
    }
  });
  await test('7. Undo brings back pending hits', async () => {
    setup('assisted');
    await land(attack('Al', 12, 9), attack('Bo', 13));
    T.recordAllPendingHits(); T.undo(); equal(pending(), 2, 'record all'); equal(hits(), 'Al:0 Bo:0 Cy:0');
    T.resetSession(); T.undo(); equal(pending(), 2, 'reset');
    click('confirmPending'); T.undo(); equal(pending(), 2, 'confirm');
    equal(T.state.api.pendingHits[0].attacker, 'Al', 'order');
    click('confirmPending'); click('confirmPending'); equal(hits(), 'Cy:0 Al:1 Bo:1');
    equal(T.state.ledger.some(item => item.undone), false, 'still marked undone');
  });
  await test('8. Consecutive in-order hits are not called out of order', async () => {
    setup('assisted');
    await land(attack('Al', 12, 9), attack('Bo', 13)); equal(T.state.api.pendingHits.map(p => p.kind).join(), 'expected,expected');
    click('confirmPending'); equal($('.pendingTitle').textContent, '⚠ HIT DETECTED');
    await land(attack('Al', 14)); equal(T.state.api.pendingHits[1].kind, 'outoforder');
  });
  await test('9. Manual mode shows no leftover chain alarm', () => {
    setup('manual', { api: { chainId: 1, chainCurrent: 50, chainTimeout: 200, chainTimeoutObservedAt: Date.now() - 600000 } });
    T.schedulerTick();
    equal(T.remainingChainSeconds(), null); equal($('.apiStrip').className.trim(), 'apiStrip'); equal(T.launcherStateClasses(), '');
  });
  await test('10. Hits do not interrupt settings', async () => {
    setup('auto', { tab: 'api' });
    type('#hkmcq-api-mode', 'manual'); type('#hkmcq-attack-poll', '20'); await land(attack('Al', 12));
    equal($('#hkmcq-api-mode').value, 'manual'); equal($('#hkmcq-attack-poll').value, '20');
    click('saveApi'); equal(T.state.api.mode, 'manual', 'saved');
    setup('auto', { tab: 'message' });
    $('#hkmcq-template').focus(); await land(attack('Al', 12)); equal(document.activeElement.id, 'hkmcq-template', 'focus');
    document.activeElement.blur();
    setup('auto', { tab: 'history' });
    await land(attack('Al', 12)); equal(document.querySelectorAll('.ledgerRow').length, 1, 'history still updates');
  });
  await test('11. Key problems pause automation and stay visible', async () => {
    for (const code of [7, 13, 16, 18]) {
      setup('auto', { tab: 'api' });
      A.errors.attacks = { code, error: 'Key problem' };
      await Promise.all([T.pollAttacks(), T.pollChain()]);
      const calls = A.calls; await T.pollAttacks(); await T.pollChain();
      equal(T.state.api.paused, true, `code ${code} paused`); equal(A.calls, calls, 'further calls');
      equal($('#hkmcq-api-status').textContent.includes(`API ${code}: Key problem`), true, 'message shown');
      equal($('[data-action="resumeApi"]').disabled, false, 'resume enabled');
    }
    A.errors = {}; click('resumeApi'); await until(() => T.state.api.reconciliationNote.includes('complete'));
    equal(T.state.api.lastError, '', 'cleared after resume'); equal(T.state.api.paused, false);
  });
  await test('12. Testing a new key does not disturb the saved one', async () => {
    setup('auto', { tab: 'api' });
    type('#hkmcq-api-key', 'typo'); await T.testApiConnection();
    equal(T.state.api.paused, false); equal(T.state.api.lastError, ''); equal(T.state.api.backoffUntil, 0);
    equal($('#hkmcq-api-status').textContent.includes('New key failed'), true, 'failure shown');
    type('#hkmcq-api-key', 'good'); await T.testApiConnection();
    equal(A.key, 'test-key', 'not saved yet'); equal($('#hkmcq-api-status').textContent.includes('New key works'), true, 'success shown');
    click('saveApi'); equal(A.key, 'good', 'saved');
  });

  await fetch('/results', { method: 'POST', body: JSON.stringify(results) });
})();
