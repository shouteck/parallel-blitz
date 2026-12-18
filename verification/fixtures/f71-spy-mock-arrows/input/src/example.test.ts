declare const config: { isEnabled: (feature: string) => boolean };
declare const mod: { Client: new () => object };

const mockIsEnabled = jest.spyOn(config, "isEnabled");
mockIsEnabled.mockImplementation((feature: string) => feature === "x");

const mockClient = jest.spyOn(mod, "Client");
mockClient.mockImplementation(() => ({ ready: true }));

const MockThing = jest.fn();
MockThing.mockImplementation(() => ({ made: true }));
