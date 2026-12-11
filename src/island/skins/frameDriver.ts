type FrameIO = {
  request: (callback: FrameRequestCallback) => number;
  cancel: (id: number) => void;
};

export function createFrameDriver(draw: FrameRequestCallback, io: FrameIO, continuous: boolean) {
  let visible = false;
  let pending: number | null = null;

  function invalidate() {
    if (!visible || pending !== null) return;
    pending = io.request((time) => {
      pending = null;
      if (!visible) return;
      draw(time);
      if (continuous) invalidate();
    });
  }

  function setVisible(next: boolean) {
    visible = next;
    if (visible) invalidate();
    else if (pending !== null) {
      io.cancel(pending);
      pending = null;
    }
  }

  return { invalidate, setVisible };
}
