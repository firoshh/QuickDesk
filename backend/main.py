from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import os
from dotenv import load_dotenv
from groq import Groq
import json
from fastapi.middleware.cors import CORSMiddleware
from pymongo import MongoClient
from datetime import datetime

# Load environment variables
load_dotenv()

# Initialize AI & Database
client = Groq(api_key=os.getenv("GROQ_API_KEY"))
mongo_client = MongoClient(os.getenv("MONGO_URI"))
db = mongo_client["quickdesk_db"]
tickets_collection = db["tickets"]

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], 
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class Ticket(BaseModel):
    description: str

@app.get("/")
def home():
    return {"message": "QuickDesk Backend + MongoDB is running!"}

@app.post("/triage")
def triage_ticket(ticket: Ticket):
    prompt = f"""
    You are an expert IT triage system. Analyze the following support issue:
    "{ticket.description}"
    
    Respond STRICTLY in a valid JSON object format with these exact keys:
    "priority" (Must be either P1, P2, P3, or P4 based on business urgency)
    "category" (e.g., Hardware, Software, Network, Access)
    "reason" (A short, single sentence explanation for the priority)
    """
    
    try:
        response = client.chat.completions.create(
            messages=[{"role": "user", "content": prompt}],
            model="llama-3.1-8b-instant",
            response_format={"type": "json_object"}
        )
        
        result = json.loads(response.choices[0].message.content)
        
        # Save to MongoDB
        ticket_document = {
            "description": ticket.description,
            "priority": result["priority"],
            "category": result["category"],
            "reason": result["reason"],
            "status": "Open",
            "created_at": datetime.utcnow().isoformat()
        }
        tickets_collection.insert_one(ticket_document)
        
        return {"ai_analysis": result, "status": "saved_to_db"}
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# --- THE MISSING ENDPOINT IS RIGHT HERE ---
@app.get("/tickets")
def get_all_tickets():
    # Fetch all tickets from MongoDB
    tickets = list(tickets_collection.find({}, {"_id": 0}))
    return {"tickets": tickets}