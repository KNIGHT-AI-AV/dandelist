/** Metro sees junction targets on another Windows drive as absolute local paths. Keep URLs portable. */
module.exports = asset => {
  const location=asset.httpServerLocation.replaceAll('\\','/');
  const marker=location.lastIndexOf('/node_modules/');
  return /[A-Za-z]:\//.test(location)&&marker!==-1
    ? {...asset,httpServerLocation:'/assets/vendor/'+location.slice(marker+'/node_modules/'.length)}
    : asset;
};
