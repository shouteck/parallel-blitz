const pickerModule = {
  PickerBuilder: jest.fn().mockImplementation(() => ({
    addView: jest.fn().mockReturnThis(),
    setSize: jest.fn().mockReturnThis(),
    build: jest.fn().mockReturnValue({
      setVisible: jest.fn(),
    }),
  })),
  LayoutBuilder: jest.fn().mockImplementation(() => ({
    addView: jest.fn().mockReturnThis(),

    build: jest.fn().mockReturnThis(),
  })),
};

test("builder mocks", () => {
  expect(pickerModule.PickerBuilder).toBeDefined();
});
