import { readUpdate } from "./check.mjs";

WorkerScript.onMessage = (request) => {
  const xhr = new XMLHttpRequest();

  xhr.onreadystatechange = () => {
    if (xhr.readyState !== 4) return;

    let answer;

    try {
      if (xhr.status !== 200) throw new Error("status " + xhr.status);
      answer = readUpdate(xhr.responseText, request);
    } catch (error) {
      answer = { problem: String(error) };
    }

    WorkerScript.sendMessage(answer);
  };
  xhr.open("GET", request.address);
  xhr.send();
};
