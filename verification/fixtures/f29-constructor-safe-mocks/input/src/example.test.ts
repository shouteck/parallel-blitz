jest.mock("./cloud", () => ({
  CloudClient: jest.fn().mockImplementation(() => mockCloudClient),
  helper: jest.fn().mockImplementation(() => mockHelper),
}));

const mockFirebaseApp = jest.fn().mockImplementation(() => ({
  ready: true,
}));
const CloudService = jest.fn(() => mockCloudService);
const lowercaseMock = jest.fn().mockImplementation(() => ({}));
