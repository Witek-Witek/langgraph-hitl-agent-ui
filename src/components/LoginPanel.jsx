import { useState } from "react";

export function LoginPanel({ onSignIn }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const { error } = await onSignIn(email, password);
    if (error) setError("Invalid email or password.");
  };

  return (
    <form className="login" onSubmit={submit}>
      <h1>Sign in</h1>
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
             placeholder="email" autoComplete="username" required />
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
             placeholder="password" autoComplete="current-password" required />
      {error && <div className="login__error">{error}</div>}
      <button className="btn" type="submit">Sign in</button>
    </form>
  );
}