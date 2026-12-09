export class HistoryManager {
  constructor(max_steps = 10) {
    this.maxSteps = max_steps;
    this.undoStack = [];
    this.redoStack = [];
  }


  get canUndo() {
    return this.undoStack.length > 0;
  }


  get canRedo() {
    return this.redoStack.length > 0;
  }


  push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.maxSteps) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }


  popUndo() {
    if (!this.canUndo) {
      return null;
    }
    const entry = this.undoStack.pop();
    this.redoStack.push(entry);

    return entry;
  }


  popRedo() {
    if (!this.canRedo) {
      return null;
    }
    const entry = this.redoStack.pop();
    this.undoStack.push(entry);

    return entry;
  }


  remapId(kind, old_id, new_id) {
    if (old_id === new_id) {
      return;
    }
    const patch_stack = (stack) => {
      for (const entry of stack) {
        if (entry.kind !== kind) {
          continue;
        }
        if (entry.id === old_id) {
          entry.id = new_id;
        }
        if (entry.before?.id === old_id) {
          entry.before.id = new_id;
        }
        if (entry.after?.id === old_id) {
          entry.after.id = new_id;
        }
      }
    };
    patch_stack(this.undoStack);
    patch_stack(this.redoStack);
  }
}
