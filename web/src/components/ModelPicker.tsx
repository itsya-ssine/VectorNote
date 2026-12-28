import type { ModelsInfo } from "../lib/types";

interface Props {
  models: ModelsInfo;
  /** The model that will answer. */
  value: string;
  onChange: (name: string) => void;
  onRefresh: () => void;
}

/** Which model answers, or what to do when none can. */
export function ModelPicker({ models, value, onChange, onRefresh }: Props) {
  if (models.problem) {
    return (
      <span className="model-problem" role="status" title={models.problem}>
        Ollama is not available.{" "}
        <button type="button" className="link" onClick={onRefresh}>
          Check again
        </button>
      </span>
    );
  }
  const missing = !models.installed.includes(value);
  return (
    <span className="model">
      {missing && (
        <span className="model-problem" role="status">
          Run <code>ollama pull {value}</code>
        </span>
      )}
      <select className="picker" aria-label="Model" value={value} onChange={(e) => onChange(e.target.value)}>
        {missing && <option value={value}>{value} (not installed)</option>}
        {models.installed.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </span>
  );
}
