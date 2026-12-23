let ( |>> ) x f = f (f x)
let ( <+> ) (a, b) (c, d) = (a + c, b +. d)
let add = ( + )
let concat = ( ^ )
let eq = ( = )
let lt x = ( < ) x
let sum = List.fold_left ( + ) 0
let join = String.concat ", "
let squares = List.map (fun x -> x * x)
let pairs = List.combine [1; 2] ["a"; "b"]
let lookup k = List.assoc k
let sorted = List.sort compare
let by_snd l = List.sort (fun (_, a) (_, b) -> compare a b) l
let show = Printf.sprintf "%d: %s (%.1f)"
let log = Printf.printf "[%s] %b\n"
let chars s = List.init (String.length s) (String.get s)
let parse s = int_of_string_opt (String.trim s)
let safe_div a b = if b = 0 then None else Some (a / b)
let pipeline x = x |> string_of_int |> String.length |> float_of_int
let first_or d l = match l with [] -> d | x :: _ -> x
let keys h = Hashtbl.fold (fun k _ acc -> k :: acc) h []
let total a = Array.fold_left ( +. ) 0. a
let annotated (x : int) (f : int -> 'a) : 'a list = [f x]
let unit_fn () = ()
let ignore_all l = List.iter ignore l
