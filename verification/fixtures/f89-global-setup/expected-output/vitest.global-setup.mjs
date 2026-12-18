import jestGlobalSetup from "./jest.globalSetup.js";
import jestGlobalTeardown from "./jest.globalTeardown.js";

export async function setup() { await jestGlobalSetup(); }
export async function teardown() { await jestGlobalTeardown(); }
