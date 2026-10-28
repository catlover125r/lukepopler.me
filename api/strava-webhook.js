// Strava appends its own query string, so it gets a clean URL instead of ?op=.
const handler = require('./runningcomp');

module.exports = (req, res) => {
  req.query = { ...req.query, op: 'strava-webhook' };
  return handler(req, res);
};
