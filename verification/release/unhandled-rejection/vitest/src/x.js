exports.track = function (promise) {
  promise.catch(() => {});
  return true;
};
