// Preloaded into every CLI run of the recording fakes (NODE_OPTIONS=--import),
// so wall-clock values Vulcan writes (run logs, timestamps in files, step
// durations) are the same on every run and every day. Test-only: production
// code is untouched. The instant comes from FAKE_NOW (ISO), default below.
const FIXED = Date.parse(process.env.FAKE_NOW || '2026-01-01T00:00:00.000Z');
const RealDate = Date;

class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED);
    else super(...args);
  }
  static now() {
    return FIXED;
  }
}
globalThis.Date = FixedDate;
export { RealDate };
