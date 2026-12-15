import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import { dictationModel, saveDictationModel } from "../../ai-provider/public";

export function DictationModel() {
  const [model, setModel] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    void dictationModel()
      .then(setModel)
      .catch(() => {
        setError("Could not read the dictation model.");
      });
  }, []);
  return (
    <div className="dictation-model">
      <label className="field">
        Dictation model
        <Input
          disabled={model === undefined}
          value={model ?? ""}
          placeholder="gpt-transcribe"
          maxLength={180}
          onChange={(event) => {
            setModel(event.currentTarget.value);
          }}
          onBlur={(event) => {
            void saveDictationModel(event.currentTarget.value)
              .then(setModel)
              .catch(() => {
                setError("Could not save the dictation model.");
              });
          }}
        />
      </label>
      <p>Microphone audio uses the API provider configured in Maintenance.</p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
