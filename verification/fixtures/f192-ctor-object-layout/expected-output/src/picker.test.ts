import { expect, test, vi } from "vitest";

const pickerModule = {
  PickerBuilder: vi.fn().mockImplementation(function () {
    return {
      addView: vi.fn().mockReturnThis(),
      setSize: vi.fn().mockReturnThis(),
      build: vi.fn().mockReturnValue({
        setVisible: vi.fn(),
      }),
    };
  }),
  LayoutBuilder: vi.fn().mockImplementation(function () {
    return {
      addView: vi.fn().mockReturnThis(),

      build: vi.fn().mockReturnThis(),
    };
  }),
};

test("builder mocks", () => {
  expect(pickerModule.PickerBuilder).toBeDefined();
});
