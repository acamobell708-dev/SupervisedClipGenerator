import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVideoDuration, exceedsCategoryMinimumDuration } from '../src/domain/videoDuration.js';

test('video duration parses YouTube ISO 8601 day/hour/minute/second values', () => {
  for (const [input, seconds] of [['PT45S', 45], ['PT3M', 180], ['PT3M1S', 181], ['PT1H2M3S', 3723], ['P1DT2H', 93600], ['P1D', 86400], ['PT180.5S', 180.5]]) {
    assert.equal(parseVideoDuration(input), seconds);
  }
  for (const input of [undefined, null, 181, '', 'P', 'PT', 'P1DT', 'garbage', 'PT-1S', 'PT0S', '181', 'PT3M trailing']) {
    assert.equal(parseVideoDuration(input), null);
  }
});

test('category duration filter accepts only known durations greater than ninety seconds', () => {
  for (const duration of ['PT59S', 'PT1M', 'PT1M30S', undefined, 'invalid']) {
    assert.equal(exceedsCategoryMinimumDuration({contentDetails: {duration}}), false);
  }
  assert.equal(exceedsCategoryMinimumDuration({contentDetails: {duration: 'PT1M31S'}}), true);
  assert.equal(exceedsCategoryMinimumDuration({}), false);
});
