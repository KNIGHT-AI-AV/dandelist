const { getDefaultConfig } = require("expo/metro-config");
const config = getDefaultConfig(__dirname);
// Opt in only for local worktrees whose read-only dependencies cross Windows drives.
if (process.env.DANDELIST_LOCAL_JUNCTIONS === "1") {
  config.transformer.assetPlugins=[...(config.transformer.assetPlugins||[]),require.resolve("./scripts/metro-asset-path.cjs")];
  const resolve=config.resolver.resolveRequest;
  config.resolver.resolveRequest=(context,moduleName,platform)=>moduleName==="expo-router/_ctx"&&platform==="web"
    ? {type:"sourceFile",filePath:require.resolve("./router-context.js")}
    : resolve?resolve(context,moduleName,platform):context.resolveRequest(context,moduleName,platform);
}
if (process.env.NODE_ENV === "production") {
  const existing=config.resolver.blockList;
  config.resolver.blockList=[...(Array.isArray(existing)?existing:existing?[existing]:[]),/[/\\]app[/\\]dev[/\\]/,/[/\\]components[/\\]membership[/\\]preview\.tsx$/];
}
module.exports=config;
