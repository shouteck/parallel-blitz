const tsJest = require("ts-jest");

const transformer = tsJest.createTransformer();

module.exports = {
  process(sourceText, sourcePath, options) {
    return transformer.process(
      sourceText.replaceAll(
        "import.meta.url",
        'require("node:url").pathToFileURL(__filename).href',
      ),
      sourcePath,
      options,
    );
  },
};
