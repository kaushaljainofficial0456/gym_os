
import {
    getWebInstrumentations,
    initializeFaro,
  } from '@grafana/faro-web-sdk';
  
  import {
    TracingInstrumentation,
  } from '@grafana/faro-web-tracing';
  
  const faro = initializeFaro({
    url: 'https://faro-collector-prod-ap-south-1.grafana.net/collect/18a9d42aa3a87af03e65794999986474',
  
    app: {
      name: 'gym_os',
      version: '1.0.0',
      environment: import.meta.env.MODE,
    },
  
    instrumentations: [
      ...getWebInstrumentations(),
      new TracingInstrumentation(),
    ],
  });
  
  export default faro;
  