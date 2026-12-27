const { buildNative } = require('./build-native.cjs');

// The packager runs this itself, so an app packaged without `npm run dist` gets the helper too.
module.exports = async ({ electronPlatformName }) => { if (electronPlatformName === 'darwin') buildNative(); };
