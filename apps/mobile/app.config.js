module.exports = ({ config }) => {
  if (process.env.DANDELIST_RETAIL_QA === "1") {
    return { ...config, version: "1.1.0" };
  }

  return config;
};
