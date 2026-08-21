FROM python:3.13-alpine

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py ./

USER nobody
EXPOSE 3010
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "3010"]
