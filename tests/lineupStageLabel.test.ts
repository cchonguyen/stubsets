import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shortStageLabel } from '../src/components/LineupTable';

describe('shortStageLabel', () => {
  it('strips a redundant trailing Stage suffix', () => {
    assert.equal(shortStageLabel('Lost Stage'), 'Lost');
    assert.equal(shortStageLabel('Lucid Stage'), 'Lucid');
    assert.equal(shortStageLabel('Main stage'), 'Main');
    assert.equal(shortStageLabel('  Kinetic   STAGE  '), 'Kinetic');
  });

  it('preserves stage names without a trailing Stage suffix or where Stage is the entire name', () => {
    assert.equal(shortStageLabel('Stage 1'), 'Stage 1');
    assert.equal(shortStageLabel('Stage A'), 'Stage A');
    assert.equal(shortStageLabel('Sahara Tent'), 'Sahara Tent');
    assert.equal(shortStageLabel('Stage'), 'Stage');
  });
});
