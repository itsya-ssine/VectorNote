import { useState } from "react";

interface Props {
  label: string;
  courses: string[];
  /** Null means outside any course. */
  value: string | null;
  onChange: (course: string | null) => void;
  disabled?: boolean;
}

// Not a possible folder name, so no course can have it.
const NEW = "/new";

/** Picks one of the courses, or takes the name of a new one. */
export function CourseField({ label, courses, value, onChange, disabled }: Props) {
  const [naming, setNaming] = useState(false);
  const isNew = naming || (value !== null && !courses.includes(value));

  return (
    <span className="course-field">
      <select
        aria-label={label}
        disabled={disabled}
        value={isNew ? NEW : (value ?? "")}
        onChange={(e) => {
          const picked = e.target.value;
          setNaming(picked === NEW);
          onChange(picked === NEW || picked === "" ? null : picked);
        }}
      >
        <option value="">No course</option>
        {courses.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        <option value={NEW}>New course...</option>
      </select>
      {isNew && (
        <input
          autoFocus={naming}
          aria-label="Name of the new course"
          placeholder="Course name"
          maxLength={60}
          disabled={disabled}
          value={value ?? ""}
          onChange={(e) => {
            setNaming(true);
            onChange(e.target.value === "" ? null : e.target.value);
          }}
        />
      )}
    </span>
  );
}
