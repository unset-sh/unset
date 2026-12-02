import { mount } from "svelte";
import "./app.css";
import App from "./app.svelte";

const target = document.getElementById("app");
if (target !== null) mount(App, { target });
