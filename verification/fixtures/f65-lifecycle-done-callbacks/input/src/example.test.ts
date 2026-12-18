declare const act: (callback: () => void) => void;
declare const startServer: (label: string) => void;

afterEach((done) => {
  act(() => {
    jest.runAllTimers();
    jest.useRealTimers();
    done();
  });
});

beforeAll((done) => {
  startServer("ready");
  done();
});

beforeEach(async (done) => {
  await Promise.resolve();
  done();
});
