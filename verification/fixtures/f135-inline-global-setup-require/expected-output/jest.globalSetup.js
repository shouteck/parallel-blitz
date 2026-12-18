// Test files get a copy of `process.env`, so setting `TZ` in one does not change the time zone.
module.exports = () => {
  process.env.TZ = require("./setup-helper");
};
